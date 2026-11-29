# 01 — System Architecture (as built)

| | |
|---|---|
| Audit date | 2026-11-14 |
| Checkout | `audit/full-system-audit-20261114` @ `53d6ee9f` (tip of `origin/codex/security-phase0-20261028`) |
| Method | Read-only repository inspection. Every statement cites a file. Nothing was run, no production request was made. |
| Convention | **Declared in repo — not yet verified on host** = the repo says so, the live server has not been checked. **unknown — not determinable from repo** = the repo cannot answer it. |
| Companion docs | `INFRASTRUCTURE.md` (hosts, backups, deploy, host checklist), `DEPENDENCIES.md` |

---

## 0. Branch topology and what production is deployed from

This is the most important structural fact about the repository, so it comes first.

### 0.1 Topology (from `git branch -a`, `git merge-base`, `git rev-list`)

| Ref | Tip | Date | Relation |
|---|---|---|---|
| `origin/main` (default branch) | `ee017840` (PR #15) | 2026-10-04 | Ancestor of the audit HEAD. HEAD is **686 commits ahead**, 0 behind. 26 merge commits among them. |
| `origin/codex/security-phase0-20261028` = audit HEAD | `53d6ee9f` (PR #27) | 2026-11-08 | Contains PRs #19–#27 plus the merged lines `repo-consolidation-20260823` (PR #10), `pricing-signup-paddle-20260823` (#11), `native-signature-remediation-20261003` (#14), `mobile-sync-exact-json-20260923`. `refs/pr/19` points at this tip, so the line looks like the head of an (apparently still open) PR into `main`; PR state is not in the repo. |
| `origin/codex/wal-retention-20260823` | `ddf6b543` | 2026-08-23 | Tagged `production/hostinger/2026-08-23-ddf6b543` ("Exact Hostinger production source after bounded local PITR rollout"). **Not an ancestor of `main` and not an ancestor of HEAD.** Merge-base with HEAD is `9a1463f6` (2026-08-08). 45 commits are on it and not in HEAD (and not in `main`); 43 of them have no same-subject commit in HEAD (e.g. `fix(ops): namespace WAL archives by PostgreSQL cluster`, `fix(ops): archive idle postgres WAL`, `feat(auth): remove organization code from login`, `fix(ops): harden server switch cutover`). `scripts/wal-archive.sh` is 314 lines in HEAD and differs from the tagged version by ~800 lines; `scripts/pitr-local-rotate.sh` is byte-identical. |
| `f9d9f849` | | 2026-08-19 | The "live executable SHA" in `README.md` L41 (re-verified 2026-08-20, on the old DataHost origin). Ancestor of both `main` and HEAD; **not** contained in `ddf6b543`. |
| Other unmerged remotes | `codex/ci-shared-prerequisite-20261004`, `codex/docs-recovery-records-20260914`, `codex/wip-workspace-recovery-20260823`, 3 dependabot branches | | Not in HEAD. |
| Tags | `v7.2.0`–`v7.2.2` (last 2026-05-26), `production/hostinger/2026-08-23-ddf6b543`, 30 `archive/2026-08-23/*` | | No release tag exists after 2026-05-26 other than the production tag. |

### 0.2 What the repo says production is deployed from

The repo gives **contradictory, time-skewed answers**. In order of recency:

| Evidence | Date | Says |
|---|---|---|
| `README.md` L41–47 | 2026-08-20 | Live = `f9d9f849…` on **DataHost** (old origin); hardened candidate not yet deployed; decision "KEEP_CURRENT_ORIGIN_ONLINE__HOLD_NEW_CUSTOMER_ONBOARDING". |
| `.github/BRANCHING.md` | 2026-08-23 | `main` "is not assumed to be live". Hostinger live = `codex/wal-retention-20260823` @ `ddf6b5435da5…`. |
| `docs/reports/2026-09-29-mobile-security-preflight-handoff.md` L69 | 2026-09-29 | Hostinger access "blocked/unverified"; origin identity not provable from a public HTTPS response. |
| `AGENTS.md` §12 (refreshed 2026-10-04) | 2026-10-04 | Production = Hostinger VPS; DataHost alias is "retired"; deploys are `scripts/deploy.sh --expected-sha <sha> [--branch <b>]` run **on the server**; "`main` is not implicitly selected or required by the script". |
| Commit `60572990` / `15a336f9` messages | 2026-11-06 / 11-08 | A deploy of `d06ea5a9` (a commit **on the HEAD line**) to "the production host" (Compose 2.40) **failed together with its rollback** on 2026-11-06; on 2026-11-07 an `.env`-only change "had to be applied by hand". This is the only repo evidence that the HEAD line is what operators are deploying. Whether any later deploy succeeded is unknown. |

**Conclusion (repo-only):** the deployable line is `codex/security-phase0-20261028` (or an ancestor of it), **not** `main`. The exact running SHA is **unknown — not determinable from repo**; it is recorded only on the host in `~/.local/state/neryth/deployed-sha` (path from `scripts/deploy.sh` L100–101) and in `release-image-digests.json`. See the host checklist in `INFRASTRUCTURE.md` §12.

**Why this matters mechanically:** `scripts/deploy.sh` (≈L2650–2658) refuses to deploy unless the *running* release SHA is an ancestor of `--expected-sha`. If the host still runs `ddf6b543` (the only SHA tagged as production), deploying the HEAD line is refused, because neither is an ancestor of the other. Either the host marker has since been moved, or a deploy path not described in the repo was used. → ARCH-01.

### 0.3 Deploy-approval gate

`scripts/deploy.sh` L90 sets `RELEASE_APPROVAL_BRANCH="codex/Neryth_prod_12Aug"`. The external-approval/evidence/image-manifest verification only runs when the deployed branch has exactly that name. No ref of that name exists in the repository. Any other branch name (including `codex/security-phase0-20261028`) skips the approval gate. → ARCH-12.

---

## 1. Component inventory

### 1.1 Runtime units

| # | Unit | Path | Language / framework (declared) | Entry point | Built & shipped how |
|---|---|---|---|---|---|
| 1 | **Backend API** | `backend/` | TypeScript 5.9, Node ≥22.13, Express `^4.22.3`, Prisma `^5.22.0`, socket.io `^4.8.3` | `backend/src/index.ts` → `dist/index.js` (`CMD dumb-init node dist/index.js`) | `Dockerfile.backend` (multi-stage, `node:22.13.0-alpine@sha256:f2dc…`), built **on the production host** by `scripts/deploy.sh` (`docker compose build --no-cache`). Image tag `neryth-app`. Non-root `node` user. |
| 2 | **Worker** | `backend/src/workers/` | Same code/image as #1, BullMQ `^5.44` | `node dist/workers/index.js` (compose `command`) | Same image `neryth-app`, second compose service `worker`. Starts only the 4 BullMQ workers (`workers/index.ts` `bootstrapWorkerContainer`). Healthcheck = `/tmp/neryth-worker-ready` mtime < 120 s. |
| 3 | **PostgreSQL 16 + pgvector 0.8.1** | compose `db` | `pgvector/pgvector:0.8.1-pg16@sha256:3319…` | image default | Pulled, digest-pinned. `archive_mode=on` (WAL spool volume). Also used by CI. |
| 4 | **Redis 7** | compose `redis` | `redis:7-alpine` (**tag only, no digest**) | `redis-server --appendonly yes --requirepass … --maxmemory 512mb --maxmemory-policy noeviction` | Pulled. Used by BullMQ, cache-invalidation pub/sub, admin rate-limit store. |
| 5 | **ClamAV** | compose `clamav` | `clamav/clamav:1.4.5-debian13-slim@sha256:c730…` | image default, read-only rootfs, `cap_drop: ALL` | Pulled, digest-pinned. 3 GB / 1 CPU limit. TCP 3310 on internal network only. |
| 6 | **Caddy + landing + main SPA** (service named `frontend`) | `Dockerfile.frontend`, `Caddyfile`, `landing_page/`, `frontend/` | Caddy 2.11.4 (`caddy:2.11.4-alpine@sha256:5f5c…`, rebuilt with `caddy-dns/cloudflare@v0.2.4` via xcaddy); SPA = Vite 7 | `caddy run --config /etc/caddy/Caddyfile` | One image: stage 1 builds the SPA (`npm ci --legacy-peer-deps && npm run build`), stage 2 builds Caddy with the Cloudflare DNS plugin, final stage copies `landing_page/` → `/srv/landing`, SPA `dist` → `/srv/app`, `Caddyfile`. Only service with published ports (80, 443). |
| 7 | **Landing site** | `landing_page/` (generated), sources `scripts/landing/**` | Static HTML/CSS/JS generated by `node scripts/landing/build.mjs` | n/a (served by Caddy at the apex) | **Generated output is committed to git** and copied by `Dockerfile.frontend`. Regenerate with `npm run build:landing`; verified by `npm run quality:landing` (CI job `landing-quality`). |
| 8 | **Main SPA / PWA** | `frontend/` | React `^18.2`, Vite `^7.3.7`, TS, Zustand `^4.5`, TanStack Query `^5`, Tailwind `^3.4`, vite-plugin-pwa, Dexie | `frontend/src/main.tsx` → `App.tsx` | Built inside `Dockerfile.frontend`. Serves tenants **and** the platform-admin UI (`src/pages/admin/*`, host `admin.<domain>`). |
| 9 | **Admin SPA `god-dashboard/`** | `god-dashboard/` | React `^18.3.1`, Vite `^6.0.3`, Zustand `^5`, react-router `^6.28`, Tailwind `^3.4` | `src/main.tsx`, dev port 5174 | **No build/deploy path in the repo.** Not referenced by `Dockerfile.*`, compose, `Caddyfile`, or `deploy.sh`; CI only builds and tests it (`ci.yml` jobs `build`, `frontend-test`). Deployment status: unknown — not determinable from repo. → ARCH-07. |
| 10 | **Mobile app** | `mobile/` | Expo SDK `~57.0`, React Native `0.86.3`, React `19.2.3`, TS `~6.0.3`, expo-router, expo-sqlite (SQLCipher vault) | `expo-router/entry` | EAS Build (`mobile/eas.json` profiles `development`, `preview`, `production`, `production-apk`). Dev-client/CNG only. Not part of the server deploy. CI = type-check/lint/tests/`expo prebuild` + SBOM. |
| 11 | **Shared package** | `shared/` | TS 5.9 + `zod ^4.6.7`; `@neryth/shared` | `shared/types/index.ts` → `dist/types/index.js` | Consumed via `file:../shared` by backend and mobile (compiled with `tsc` in `postinstall`/`prebuild`/`pretest` hooks). Also holds `shared/commercial/catalog.mjs` used by the landing build. Frontend does **not** declare it as a dependency (only `COPY shared/` in its Dockerfile). |
| 12 | **Zapier integration** | `zapier-integration/` | `zapier-platform-core 19.1.0`, plain JS | `index.js` | Published to Zapier out-of-band (runbook `docs/runbooks/zapier-private-beta.md`). CI only runs its contract test + `npm audit`. Talks to the backend **external API** (`/api/external/*`, API-key auth). |
| 13 | **Schedulers (host)** | `scripts/install-production-schedules.sh`, crontab via `deploy.sh reconcile_cron` | bash | systemd timers **or** legacy cron (`NERYTH_SCHEDULE_OWNER`) | See `INFRASTRUCTURE.md` §8. |
| 14 | **Owner-Mac backup puller** | `scripts/pull-encrypted-backup.sh`, `scripts/install-owner-mac-*.sh` | bash, LaunchAgent on a macOS workstation | n/a | Not a server component; part of the backup chain in zero-cost mode. |

### 1.2 Tooling / test units (not runtime)

| Unit | Path | Purpose |
|---|---|---|
| Playwright e2e | `tests/e2e/` (17 specs), `playwright.config.ts`; `tests/landing/` (4 specs) | Release validation; **only the landing suite runs in CI** (`landing-quality`). |
| k6 load tests | `stress-test/scripts/01…08*.js`, `stress-test/mobile-v1/` | Out-of-band release validation (100 VU profiles); CI only parses/validates the mobile harness (`k6 inspect`). |
| Mobile e2e | `mobile/e2e/` (Maestro flows, fixtures), `scripts/mobile-e2e/` | Out-of-band. |
| Ops/contract tests | `scripts/*.test.cjs` (136 files) | Node test-runner contracts for deploy/backup/staging scripts; invoked by `npm run check:ops-security`, `check:server-switch`. |
| Agent tooling (dev only) | `.claude/` (62 tracked files: 15 agents, 29 command entries, hooks), `.codex/` (36), `.agents/skills/` (48), `.conductor/state.json`, `.superpowers/`, `.v8/`, `.mcp.json` (postgres, github, filesystem, chrome-devtools) | Claude Code / Codex / "Conductor" orchestration. `.conductor/state.json`: schedule `paused: true`, "retired from active release authority on 2026-08-19". `.claude/hooks/pre-tool-use.sh` blocks agent edits to compose/Dockerfiles/Caddyfile/`tenantResolver.ts`/`god-dashboard/`. Nothing here is shipped. |
| Reports/plans | `docs/` (521 tracked files, 124 MB on disk), root-level `V7.*`, `NERYTH_*.html`, etc. | See ARCH-09. |

---

## 2. Architecture diagram

```mermaid
flowchart LR
  subgraph Clients
    B["Browser: tenant app (PWA)<br/>app.* and *.domain"]
    A["Browser: platform admin<br/>admin.domain (same SPA bundle)"]
    L["Landing visitors<br/>apex domain"]
    M["Mobile app (Expo)<br/>Bearer + signed requests"]
    Z["API-key / Zapier clients<br/>/api/external"]
    C["Custom tenant domains<br/>(on-demand TLS)"]
  end

  CF["Cloudflare<br/>proxy / WAF / CDN"]

  subgraph VPS["Single VPS (Docker Compose, network: internal)"]
    CADDY["frontend container: Caddy 2.11<br/>:80 :443 (only published ports)<br/>static: /srv/landing, /srv/app"]
    API["backend (Express 4, socket.io /ws)<br/>:3001 internal<br/>also runs pg-boss + mobile sync recovery + timers"]
    WK["worker<br/>BullMQ: 4 queues"]
    PG[("PostgreSQL 16 + pgvector<br/>vol pgdata + WAL spool")]
    RD[("Redis 7<br/>AOF, 512mb, noeviction")]
    CL["ClamAV<br/>tcp 3310"]
    UP[("uploads volume<br/>/app/uploads")]
  end

  L --> CF
  B --> CF
  A --> CF
  M --> CF
  Z --> CF
  CF -->|"fixed hosts: only Cloudflare IPs accepted"| CADDY
  C -->|"direct to :443, ask-endpoint gated"| CADDY
  CADDY -->|"/api /ws /uploads /mobile-private"| API
  CADDY -.->|"on-demand TLS ask: /api/internal/check-domain"| API
  API --> PG
  API --> RD
  API --> UP
  API -->|"upload scan"| CL
  WK --> RD
  WK --> PG
  WK --> UP
  WK --> CL
  RD -. "pub/sub cache invalidation" .-> API

  subgraph Outbound["Outbound integrations (declared in compose / .env.production.example)"]
    SMTP["SMTP (Gmail pilot path)<br/>SendGrid: wired, disabled"]
    AI["OpenAI (default)<br/>Anthropic / Ollama optional"]
    SENTRY["Sentry (backend + browser)"]
    PUSH["APNs / FCM (mobile push)<br/>MOBILE_PUSH_ENABLED=false default"]
    S3["S3-compatible / B2<br/>STORAGE_PROVIDER=s3 option; B2 for backups"]
    TS["Cloudflare Turnstile"]
    WA["WhatsApp Business (env only)"]
    PADDLE["Paddle billing<br/>readiness only, checkout closed"]
    CFAPI["Cloudflare API<br/>DNS-01 + cache purge"]
    HB["Uptime heartbeat + Sentry probe URLs"]
  end
  API --> SMTP
  WK --> SMTP
  API --> AI
  WK --> AI
  API --> SENTRY
  WK --> SENTRY
  API --> PUSH
  API --> S3
  API --> TS
  API --> WA
  API --> PADDLE
  CADDY --> CFAPI

  subgraph Host["Host-level (outside compose)"]
    SCH["systemd timers or cron:<br/>monitor, backup, WAL, PITR"]
    MAC["Owner Mac LaunchAgent<br/>pulls encrypted backups"]
    B2["Backblaze B2 (immutable)<br/>b2 mode only"]
  end
  SCH --> PG
  SCH --> UP
  SCH --> HB
  SCH --> MAC
  SCH -.-> B2
```

Notes on the diagram:

* `Caddyfile` host blocks: apex `{$APP_DOMAIN}` (static landing, **no** `/api` proxy — `/api/*`, `/app/*`, `/login*`, `/register*`, `/dashboard*` are 301-redirected to `app.`), `www.` (301 to apex), `app.` (SPA + `/api/*`, `/uploads/*`, `/mobile-private/*`, `/ws/*`; `/api/internal/*` answered 404 publicly), `*.{$APP_DOMAIN}` wildcard (identical SPA/API handling; this is how `admin.` and tenant subdomains reach the SPA), and `:443` with `tls { on_demand }` for verified tenant custom domains. The four fixed-host blocks `abort` any TCP peer that is not in Cloudflare's published ranges (`cloudflare_origin_only`, ordered first with `order route first`). The on-demand `:443` block has no such gate. `/api/internal/check-domain` is also exposed on the backend before tenant resolution for Caddy's `ask`.
* `worker` and `backend` share the uploads volume and the same image; the backend compose service sets `RUN_BULLMQ_WORKERS=false`, the worker sets `true`.
* Cloudflare API tokens: `DNS_API_TOKEN` is injected into the Caddy container (DNS-01); `deploy.sh` uses a Cloudflare token for cache purge (`CLOUDFLARE_PURGE_REQUIRED`).
* Paddle: only `services/billing/paddleReadiness.ts` and landing/`shared/commercial` readiness checks exist; `PADDLE_ENVIRONMENT=disabled`, `PADDLE_PAID_CHECKOUT_ENABLED=false` in the template. No live billing call found.
* WhatsApp: env vars are passed to the backend container; where they are consumed was not traced (treat as wired-but-unverified).

---

## 3. Request lifecycle

### 3.1 Actual order (`backend/src/index.ts`, `backend/src/routes/index.ts`)

| # | Step | Source |
|---|---|---|
| 0 | `trust proxy = 1`; ETag and `x-powered-by` disabled | `index.ts` L58–64 |
| 1 | Promote `CF-Connecting-IP` onto `req.ip` (unconditional; relies on Caddy rewriting the header and the backend not being published) | L72 |
| 2 | `cspNonce` → `helmet` (CSP with per-request nonce, HSTS 1y, frameguard deny) → `Permissions-Policy` | L108–150 |
| 3 | `cutoverWriteGuard` (blocks tenant/business mutations while `CUTOVER_WRITE_MODE=blocked`) | L157 |
| 4 | `mountMobilePrivateUploads`, `mountEmailDeliveryWebhook`, `mountSendGridEventWebhook` (raw-body, server-to-server, **before** CORS/body parsing) | L158–163 |
| 5 | `cors` (async: env allow-list incl. `https://*.` wildcard, then **DB lookup** of `tenantDomain` for verified custom domains) + CORS-rejection handler → `Vary: Origin` → `GET /robots.txt` | L326–354 |
| 6 | `mobileResponseBoundary` → `mobileJsonBody` → `express.json({limit:'10mb'})` → `urlencoded` → `cookieParser` | L363–367 |
| 7 | `enforceJsonContentType` → `validatePayloadStructure` → `sanitizeInput` → `normalizeErrorResponse` | L373–378 |
| 8 | `requestId` (server-side only, not echoed), release-rehearsal admin-loopback attestation | L386–394 |
| 9 | `GET /api/internal/check-domain` (Caddy `ask`; before tenant resolution) | L412 |
| 10 | **`resolveTenant`** (host → company via subdomain / `Company.customDomain` / `TenantDomain`; `admin` subdomain ⇒ `req.isAdminDomain`) | L415 |
| 11 | `usageMeteringMiddleware` (observes response; failures isolated) | L420 |
| 12 | `/api/v1/mobile` → `mobileMutationLimiter`; `csrfTokenSetter`; `csrfProtection` (double-submit cookie `csrf-token` / `X-CSRF-Token`, exemptions for public POSTs and mobile) | L425–427 |
| 13 | `auditMiddleware` | L430 |
| 14 | `/api`: `Cache-Control: no-store`; **`generalLimiter`** (500 / 15 min / `tenantId:ip`, in-memory store); dedicated limiters on login, workspace select, admin login/MFA, forgot/reset password, refresh, verify-email, set-password, register (each mounted on both `/api/...` and `/api/v1/...`) | L471–504 |
| 15 | `GET /api/csrf-token`; `GET /api/files/download` (HMAC-signed local-storage links); `/uploads` → `denyLegacyUploadAccess` | L511–545 |
| 16 | `app.use('/api', routes)` (see 3.2) → `/api` `notFoundHandler` → Bull Board at `/admin/queues` → (production only) bot-scan 404 list, `express.static(frontend/dist)` and SPA fallback → `notFoundHandler` → `errorTracker` → `errorHandler` | L548–657 |

### 3.2 Inside `routes/index.ts`

1. Public: `GET /health`, `/health/ready`, `/health/live`; `/health/detailed` is operator-only (`authenticateAdmin`, `requireNonRecoveryAdminSession`, `requireAdminBootstrapEnrollment`, `security.read`); `/internal/check-domain`; `/register`, `/scan`, `/error-report`.
2. `v1` router (`/api/v1/*`, **mirrored again at `/api/*`** — "backward compatibility", `router.use('/', v1)`): auth routers (`impersonation`, `adminBootstrap`, `adminAuth`, `auth`), `/register`, `/subscription`, then the admin namespaces (each prefixed with `authenticateAdmin → requireNonRecoveryAdminSession → requireAdminBootstrapEnrollment`) mounted before the generic `/admin`, then tenant modules.
3. Tenant modules apply `authenticate` and `requireRole(...)` **inside each route file** (54 and 39 route files respectively). The facility pipeline is **not global**: `facilityResolver` appears only in `routes/index.ts` (fleet, certificates, surveys, compliance mounts), `routes/predictions.ts`, `routes/sla.ts`; `checkFacilityFeature` only in the same mounts. Other modules enforce facility scope in services (`facilityScopeService`, `getAccessibleFacilityIds`).
4. `/api/external/*` → `externalApiKeyAuth` + `requireApiPermission('read|write:…')`. `/api/v1/mobile/*` → mobile router (Bearer token via `mobileAuth`, signed requests).
5. Tenant data access should use `getTenantPrisma(companyId)` / `req.tenantPrisma` (Prisma `$extends` in `config/tenantPrisma.ts`).

### 3.3 Differences from `CLAUDE.md` ("Middleware Chain Order")

CLAUDE.md: `rateLimiter → helmet → cors → authenticate → tenantResolver → facilityResolver → checkFacilityFeature → requireRole → validateInput → handler → auditLog`.

| Claim | Reality |
|---|---|
| rateLimiter first | Rate limiting is **after** helmet, CORS (incl. a DB lookup), the 10 MB JSON parser, sanitisation, tenant resolution, usage metering, CSRF and audit. Unauthenticated callers therefore pay body-parse + DB-lookup cost before being limited. Limiters are in-memory (per process, reset on restart). |
| `authenticate` before `tenantResolver` | Reversed: `resolveTenant` is global and runs first; `authenticate` is per-router. |
| `facilityResolver → checkFacilityFeature` is part of the chain | Only on 6 mount points / 2 route files (see 3.2). |
| `validateInput` | express-validator chains live inside route handlers; global equivalents are `enforceJsonContentType`, `validatePayloadStructure`, `sanitizeInput`. |
| `auditLog` after handler | `auditMiddleware` is registered **before** routes (hooks the response lifecycle). |
| (absent) | CSRF, cutover write guard, mobile boundary, usage metering, signed-link and webhook pre-mounts are not mentioned in CLAUDE.md. |

→ ARCH-06.

---

## 4. Backend module map

71 route modules (`backend/src/routes/*.ts`, non-test), 122 top-level service files, 46 AI service files. Grouped:

| Domain | Route modules | Main services |
|---|---|---|
| Auth & identity | `auth`, `adminAuth`, `adminBootstrap`, `impersonationHandoff`, `tenantAccess`, `registration`, `demo` | `authService`, `adminSessionService`, `adminTotpService`, `adminPasskeyService` (WebAuthn), `adminTrustedDeviceService`, `adminRateLimitService`, `tenantAccessService`, `tenantAdminRecoveryService`, `selfServiceVerificationCommandService`, `initialAdminBootstrapService` |
| Platform admin | `admin`, `adminActivity`, `adminUsage`, `adminAiUsage`, `adminAnalytics`, `adminSupport`, `adminProviderIncidents`, `godDashboard` | `adminAuditService`, `adminTenantUserService`, `analyticsService`, `aiUsageAnalyticsService`, `customDomainService`, `securityEventOutboxService` |
| Assets & maintenance | `facilities`, `facilityTypes`, `systems`, `parts`, `bom`, `runningHours`, `maintenance`, `maintenanceTypes`, `pmThresholds`, `checklists`, `fleet`, `qrCodes`, `scan` | `facilityService`, `maintenanceService`, `pmTriggerService`, `checklistService`, `measurementService`, `qrCodeService` |
| Work execution | `workOrders`, `workOrderComments`, `workOrderMaterials`, `timeEntries`, `shifts`, `sla`, `personnel`, `ranks` | `slaService`, `shiftHandoverService`, `timeEntryService`, `personnelAuthorizationService`, `capabilityService` |
| Inventory & procurement | `inventory`, `suppliers`, `purchaseOrders`, `materialRequests`, `procurementInbox`, `procurementReconciliation` | `inventoryService`, `inventoryScopeService`, `procurement*Service`, `purchaseOrderService`, `purchaseReceiptService`, `seedInventoryLedger` |
| Compliance | `certificates`, `surveys`, `compliance` | `certificateService`, `surveyService`, `complianceService` |
| Documents & AI | `documents`, `manuals`, `ai`, `predictions`, `search` | `services/ai/*` (RAG pipeline, embeddings, chat, copilot, prediction, system KB), `documentMalwareScanService`, `clamAvScannerClient`, `photoService` |
| Reporting | `reports`, `dashboard`, `measurements` | `services/reporting/{reportEngine,reportExporter,pdfGenerator}` (puppeteer-core + Chromium) |
| Notifications & email | `notifications`, `notificationStream` (SSE), `notificationPreferences`, `emailDeliveryWebhook`, `sendgridEventWebhook`, `feedback`, `support`, `errorReport` | `notificationDispatcher`, `notificationOutboxService`, `emailService`, `emailOutboxReconciliationService`, `emailSubmissionQuarantineService`, `sendgridDeliverabilityMonitor` |
| Integrations | `apiKeys`, `externalApi`, `webhooks`, `integrations`, `devices` | `apiKeyScope`, `safeOutboundRequest` util |
| Mobile | `mobile`, `mobilePrivateUploads` | 30+ `mobile*Service` files (auth, sync protocol/processor/persistence, attachments (local/S3), push (APNs/FCM), deletion, delivery notifier) |
| Billing/plan | `subscription` | `planService`, `planDefinitions`, `subscriptionLifecycleService`, `subscriptionUsageService`, `tenantQuotaService`, `billing/paddleReadiness` |
| Branding | `branding` | `brandingAssetValidation` |

### 4.1 Queues, workers, schedules

Two independent job systems:

| System | Backing store | Defined in | Runs in | Contents |
|---|---|---|---|---|
| **BullMQ** | Redis | `queues/index.ts` (`QUEUE_NAMES`), `workers/*.ts` | **worker** container (and optionally API if `RUN_BULLMQ_WORKERS≠false`) | `document-processing`, `document-malware-scan`, `prediction-calculation`, `pdf-generation`. Concurrency from `WORKER_*_CONCURRENCY`. A retired `email-notification` queue name is kept for read-only inventory. Bull Board mounted at `/admin/queues` in the API (not routed by Caddy, so not publicly reachable through the proxy). Plus a malware-reconciliation timer (`documentMalwareReconciliationRuntime`, 60 s). |
| **pg-boss** (`12.11.2`) | Postgres (own schema) | `services/jobQueue.ts` | **API** process (started in `startServer` when `CUTOVER_WRITE_MODE=enabled`) | Cron-scheduled: `maintenance-notifications` `0 */6 * * *`; `work-order-generation` `0 6 * * *`; `procurement-outbox-drain` `* * * * *`; `sendgrid-deliverability-monitor` `*/5 * * * *`; `sendgrid-daily-escalation` `0 7 * * *`; `storage-deletion-reconcile` `* * * * *`; `subscription-lifecycle-reconcile` `15 * * * *`; `self-service-verification-commands` `* * * * *`; `error-tracking-retention` `30 3 * * *`. |
| In-process timers | n/a | `index.ts`, `workers/mobileSyncWorker.ts`, `workers/documentMalwareReconciliationRuntime.ts` | API (`startMobileSyncRecoveryRuntime`; 30 s post-boot maintenance/WO generation; 30-min login-attempt purge, 48 h retention; usage-metering flush) | The worker bootstrap does **not** call `startMobileSyncRecoveryRuntime`, although compose passes mobile push/attachment env to the worker (declared intent vs. code mismatch — verify). |

When `CUTOVER_WRITE_MODE=blocked` (the default), sockets, pg-boss, schedulers and BullMQ consumers are intentionally absent (`index.ts` L681–745).

### 4.2 Realtime

* socket.io server, engine path `/ws` (`socket/socketServer.ts` L470), `cors.origin: '*'` with real validation in the auth middleware. Rooms: per-user (`userRoomName(companyId,userId)`) and per-work-order (`workOrderRoomName(companyId, facilityId, workOrderId)`).
* Namespace `/mobile` (`socket/mobileRealtime.ts`): authorised subscriptions per room, same engine path.
* **No Redis adapter**; connection/room registries are in-process Maps → single backend instance only.
* SSE: `GET /api/v1/notifications/stream` (`routes/notificationStream.ts`), `POST /api/v1/ai/chat/stream` (`routes/ai.ts`).

---

## 5. Data architecture summary

* **Schema**: `backend/prisma/schema.prisma`, 4 075 lines, **110 models, 69 enums**, 75 migrations (first `20260710120000_v76_baseline`, last `20261003202000_…`). Extensions: `vector` (pgvector). Generator `binaryTargets` incl. `linux-musl-openssl-3.0.x`.
* **Tenancy model**: `Company` (tenant; `subdomain` unique, optional `customDomain`, plan/status/limits) → `Facility` (`companyId`, `sector` enum with 11 sectors, soft-delete `deletedAt`) → `System` → `Part` → records. 93 of 110 models carry `companyId`; 48 carry `facilityId`. Users have a role (`SUPER_ADMIN > ADMIN > MANAGER > TECHNICIAN > VIEWER > REQUESTER`) and `FacilityAssignment`s. Platform administrators are a separate identity space (`AdminUser`, `AdminRole`).
* **Isolation mechanism**: Prisma client extension in `config/tenantPrisma.ts` auto-injects `companyId` filters/creates for models listed in `TENANT_SCOPED_MODELS` (90 entries) plus soft-delete handling. **PostgreSQL row-level security is not used** (no `ROW LEVEL SECURITY`/`POLICY` in any migration). Eight models that have a `companyId` column are not in the list: `LoginAttempt`, `Subscription`, `SubscriptionEvent`, `SubscriptionUsageSnapshot`, `SelfServiceEnrollment`, `InventoryBalanceCheckpoint`, `UsageThreshold`, `UsageAlert` (may be intentional — platform/billing tables; to be reviewed by the DB/security audit). CI lints: `check:raw-sql`, `check:upsert` (tenant scope in raw SQL/upserts). → ARCH-05.
* **File storage**: `STORAGE_PROVIDER=local|s3`. Production default (zero-cost pilot) = local Docker named volume `neryth_uploads` mounted at `/app/uploads` in backend **and** worker; hard budget `STORAGE_BUDGET_HARD_LIMIT_BYTES` (512 MiB default) enforced with a filesystem lock; object keys built by `createStorageObjectKey(tenantId, category, filename)`; downloads via HMAC-signed `/api/files/download` links; legacy `/uploads/*` is denied; mobile private attachments via `/mobile-private/*` with capability secret. Optional S3-compatible provider (`S3_*`). Backups include the uploads volume (`tar` of `/app/uploads`).
* **Caches**: per-process L1 user cache (10 s TTL) invalidated by Redis pub/sub (`cacheInvalidator`); BullMQ and admin rate-limit store in Redis; Redis AOF persistence, `noeviction`, 512 MB cap; `config/cache.ts`.
* **Search / RAG**: `pgvector` columns `vector(1536)` on document embeddings and `rag_conversations`-related tables (schema L2436, L2482); HNSW cosine index only on `system_kb_chunks` (migration `20260812130000_system_kb`); ingestion = LangChain text splitter (`CHUNK_SIZE=1000`, `CHUNK_OVERLAP=200`) → OpenAI `text-embedding-3-small` (default; Anthropic/Ollama selectable via `AI_PROVIDER`) → BullMQ `document-processing`; retrieval in `utils/vectorSearch.ts` / `services/ai/ragService.ts` requires `companyId` + `facilityId` and validates the facility is active in the tenant. Guardrails: `AI_ENABLED`, per-minute and per-day token budgets, `promptBudget`, `providerDataBoundary`. Global record search (`/search`) is separate (command palette).

---

## 6. Frontend architecture

**Main SPA (`frontend/`)**

* Routing: `react-router-dom ^7` `BrowserRouter` in `App.tsx`; ~141 `path=` entries; 93 entries in `src/pages` (incl. `pages/admin`); most pages `React.lazy`; guards `RequireFeature`, `RequireCapability`, `RequireNavigation`.
* State: Zustand stores (`authStore`, `facilityStore`, `networkStore`, `brandingStore`, `chatStore`, `selectionStore`, `adminStore`); server state via TanStack Query (`services/queryClient.ts`, `queryKeys.ts`); forms `react-hook-form`.
* API layer: single axios client `services/client.ts` (`baseURL` `/api` or `VITE_API_URL`, `withCredentials`, CSRF bootstrap from `/csrf-token`, `Authorization: Bearer` from the in-memory token, 401 → coordinated refresh), per-domain modules in `services/api/*` (34 files), separate `adminApi.ts`.
* Session handling: `services/sessionRefresh.ts` uses `navigator.locks` / `localStorage` lease / `BroadcastChannel` to coordinate refresh across tabs; `sessionBoundary` wipes principal-scoped client state on logout/role change.
* i18n: `react-i18next`, 11 locales in `src/i18n/locales` (ar, de, en, es, fr, ja, ko, pt, ru, tr, zh); CI `check-i18n-parity.js --strict`, `check:i18n-leak`.
* Offline/PWA: `vite-plugin-pwa` (`sw-network-only-v4.js`, `autoUpdate`); precache only hashed assets; `NetworkOnly` for `/api/*` and protected media; `NetworkFirst` navigation shell (24 h); Dexie/IndexedDB in `src/db/` (`offlineDatabase`, `localDraftStore`, `readSnapshotStore`, `syncEngine`) with principal-bound stores; mutations require online (`assertOnlineForMutation`). `vite.config.ts` still contains Google Fonts and `cdn.jsdelivr.net` runtime-cache rules although the Caddy CSP removed those origins (dead rules).
* Build flags: `VITE_API_URL`, `VITE_SOCKET_URL`, `VITE_SENTRY_DSN`, `VITE_TURNSTILE_SITE_KEY`, `VITE_ENABLE_BRANDING`, `VITE_ENABLE_CUSTOM_DOMAINS`, `VITE_AI_ENABLED` (compose build args).
* Admin UI: `src/pages/admin/*` (17 files) inside the same bundle, reached on host `admin.<domain>`; uses `adminStore`/`adminApi` and cookie-based admin session.

**Admin SPA `god-dashboard/`**: separate Vite 6 project (own `package.json`, 16 pages: Companies, Facilities, ActivityLog, ErrorMonitor, FeedbackCenter, …); Bearer token from a persisted Zustand store (`god-auth-storage`), calls `/auth/admin/session/refresh`. Its own `CLAUDE.md` is stale (says Vite 5, routes under `routes/admin/god/*.ts`; actual file is `routes/godDashboard.ts`). No deployment path (see 1.1 #9).

**Mobile app (`mobile/`) ↔ backend**: `/api/v1/mobile/*` only (never the unversioned mount). Contract: negotiated contract header, canonical mobile error body, contract-sized JSON parser, `@neryth/shared` Zod schemas, Ed25519 (`@noble/ed25519`) request/device signatures, Bearer access token + rotating refresh token, device-bound authorisation with a native "session fence" module. Offline: SQLCipher vault via `expo-sqlite`, durable drafts/queue, sync protocol (`mobileSyncProtocol/Processor/Persistence`, receipts, conflict states), multipart attachments (local provider or private S3), realtime on `/ws` namespace `/mobile`, push via APNs/FCM (disabled by default). Release gating by `mobile/scripts/verify-release-config.cjs` for EAS production profiles.

---

## 7. Auth architecture

**Tenant users (web).** Login (`/api/v1/auth/login`, optional workspace selection when an email maps to several companies) issues an HS256 JWT **access token (15 min)** and a **refresh token (7 d)**. The server sets both as `httpOnly`, `sameSite=strict`, `secure` cookies (`access_token` path `/`, `refresh_token` path `/api`, domain `COOKIE_DOMAIN`), while the SPA keeps the access token in memory and also sends it as `Authorization: Bearer`; `authenticate` accepts the cookie or the header. The refresh token is an opaque 64-byte random value stored server-side only as a hash (`authService.hashToken`); it rotates on use, the server raises a distinct "already rotated" error for concurrent use, and the browser coordinates refresh across tabs with a Web Lock/`localStorage` lease and a 30 s retry window. State-changing requests need a double-submit CSRF token. Role/authorisation changes propagate via a version fingerprint (`userAuthorizationVersion`) and Redis pub/sub cache invalidation (revocation store unavailability fails closed). **Platform admins** use a separate identity, JWT secret (`ADMIN_JWT_SECRET`), cookies (`admin_access_token`, `admin_refresh_token`, session cookie, 8 h), mandatory TOTP and/or WebAuthn passkeys, trusted-device cookie, step-up for sensitive actions, Redis-backed attempt limits. **Mobile** uses Bearer + rotating refresh tokens stored in the device secure vault with device-bound signatures. **API clients** use hashed API keys with scoped permissions on `/api/external`. The main SPA's persisted Zustand slice (`authStore` `partialize`) stores only a stripped user object (no token, no email); god-dashboard persists a user object under `god-auth-storage` and keeps the token in memory per its own comment.

```mermaid
sequenceDiagram
  autonumber
  participant SPA as Browser SPA
  participant CD as Caddy
  participant API as Backend
  participant R as Redis
  participant DB as PostgreSQL
  SPA->>CD: GET /api/csrf-token
  CD->>API: proxy (client IP normalised)
  API-->>SPA: Set-Cookie csrf-token
  SPA->>API: POST /api/v1/auth/login (+ X-CSRF-Token exempt)
  API->>DB: verify password (bcrypt), company/user eligibility
  API->>DB: store refresh token (hashed), device session
  API-->>SPA: Set-Cookie access_token (15m, path /), refresh_token (7d, path /api); body: user + access token
  SPA->>API: GET /api/v1/... (Cookie + Authorization: Bearer)
  API->>R: revocation / authz-version check (L1 cache 10s)
  API-->>SPA: 200
  Note over SPA,API: access token expires
  SPA->>API: POST /api/v1/auth/refresh (refresh cookie, tab-coordinated lock)
  API->>DB: rotate refresh token (reject reuse)
  API-->>SPA: new cookies + token
  SPA->>API: POST /api/v1/auth/logout
  API->>R: publish invalidation
  API-->>SPA: clear cookies
```

---

## 8. CI/CD

### 8.1 `.github/workflows/ci.yml` (single workflow, 9 jobs)

Triggers: `push` to `main`/`develop` (no `develop` branch exists), `pull_request` targeting `main`. Permissions `contents: read`. All third-party actions are pinned to commit SHAs. Node `22.13.0`.

| Job | What it does |
|---|---|
| `lint-and-typecheck` | coverage-checker self-test, CI supply-chain contract, `npm ci` shared/backend/frontend, Prisma generate, `tsc --noEmit` (backend with 4 GB heap), ESLint backend + frontend. |
| `test-backend` | Postgres service (`pgvector 0.8.1-pg16` pinned digest), `prisma migrate deploy` onto an empty DB, second DB for reconciliation lease test, `vitest`, AI contract tests (no provider calls), coverage run + **ratchet/patch policy** (`scripts/check-coverage.cjs`, baseline 49.99 % lines). |
| `frontend-test` | vitest + coverage ratchet for `frontend` (baseline 14.07 % lines) and `god-dashboard` (24.55 %). |
| `i18n-parity` | strict parity across 11 locales. |
| `mobile-quality` | `tsc`, ESLint, unit/kernel/component/contract tests, `expo-doctor`, `expo prebuild` + Apple privacy-manifest diff, npm-audit exception validator, CycloneDX SBOM, k6 parser, secret scan, store-metadata and attestation tests. |
| `landing-quality` | `npm run quality:landing` (unit, build, SEO, performance budget, Playwright landing suite). |
| `build` | needs lint, backend tests, frontend tests, mobile, i18n; builds backend, frontend and god-dashboard; uploads `dist` (3 days). |
| `docker` | needs `build`; only `main` or PRs; `docker build` of both images, **no push, no scan**. |
| `security-scan` | needs lint only (not required by `build`): `check:raw-sql`, `check:upsert`, `check:api-contract`, `check:ops-security`, Postgres 15→16 upgrade docker test, `check:server-switch`, i18n-leak lint, `npm audit --audit-level=high --production` for backend/frontend/zapier, Trivy filesystem scan (HIGH/CRITICAL, `ignore-unfixed`). Mobile audit is inside `mobile-quality`. |

**What gates a merge:** branch protection / required checks are GitHub settings and are **unknown — not determinable from repo**. Observations: the PRs merged into the HEAD line (#20–#27) have a non-`main` base, so the `pull_request: branches: [main]` trigger does not apply to them; CI covers the line only through PR #19 (head = this branch → base `main`) while it is open. `docs/superpowers/plans/2026-08-20-neryth-reliability-hardening.md` L19 records hosted checks failing before running any step because of an account billing/spending-limit annotation (2026-08-20); current state unknown. Playwright e2e and k6 load tests are **not** in CI ("run out-of-band", `AGENTS.md`). `.github/dependabot.yml` covers `github-actions` only (no npm).

### 8.2 Release to the server

There is **no automated CD**. A human runs `scripts/deploy.sh` **on the production VPS** (git checkout at `/home/nerythdeploy/neryth`, per `AGENTS.md` §12). Summary (details in `INFRASTRUCTURE.md` §10): safe `.env` load (0600, no overrides of control vars) → branch/SHA checks (`--expected-sha` mandatory, clean tree, `flock`) → optional external approval gate (only for the branch literal `codex/Neryth_prod_12Aug`) → pre-deploy backup (`BACKUP_KIND=predeploy`, owner-Mac ACK) → `git fetch` + `git merge --ff-only` → require running SHA ancestor of target → tag current images `neryth-rollback-*:<sha12>` → free-disk check (≥20 GB) and `docker builder prune --all` → **`docker compose build --no-cache` on the host** → `up -d db redis` → provision least-privilege DB roles → `prisma migrate deploy` via one-off container with owner credentials (quiescing writers first for "quiescence migrations") → re-apply grants → `docker compose up -d --remove-orphans` → `monitor.sh` health loop (checks release identity, image IDs, API, frontend, landing, service worker, TLS, queues, ClamAV signatures, backups) → Cloudflare cache purge → prune old rollback images → write `deployed-sha` marker + `release-image-digests.json` → post-commit monitor. Failure before the migration boundary → automatic image rollback using the running release's own compose file (`restore_release_compose_file`, added 2026-11-08). Failure after the migration boundary → **fail-forward only** (`--resume-forward`); the database is never rolled back automatically.

### 8.3 Environments

| Environment | Exists? | Evidence |
|---|---|---|
| Production | Yes — single Hostinger VPS (`AGENTS.md` §12); old DataHost declared retired. | Declared in repo — not yet verified on host |
| Staging | **No persistent staging.** `docs/runbooks/production-like-staging-gates.md` status line: "IMPLEMENTED, FAIL-CLOSED, LIVE REHEARSAL NOT YET EXECUTED"; a disposable, owner-Mac-hosted rehearsal harness (`scripts/staging-*`, Colima `neryth-staging`) is the closest thing. `custom-domain-staging.md`: "staging-only, approval-gated", refuses non-loopback targets. | docs |
| Local dev | `docker-compose.yml` (stale, see ARCH-14), `start-dev.sh`, `npm run dev`. | |
| Release rehearsal | `scripts/rehearse-release.sh`, `run-guarded-predeploy-acceptance.sh`, release-100vu k6. | |

---

## 9. Testing

| Package | Test files (tracked) | Runner | In CI? |
|---|---|---|---|
| `backend` | 405 (`*.test.ts`; 72 under `src/__tests__`) + 9 script tests | Vitest 4.1.12 (`globals`, node env, v8 coverage) | Yes (against real Postgres service) |
| `frontend` | 166 | Vitest + Testing Library + happy-dom + MSW | Yes |
| `god-dashboard` | 4 (harness added 2026-11-06) | Vitest | Yes |
| `mobile` | 132 `*.test.*` in tree + `mobile/tests/` (147 files) | node:test (unit, contract), Jest-expo (kernel, component) | Yes |
| `shared` | 6 | Vitest | Indirectly |
| `zapier-integration` | 1 contract test + `validate-local.cjs` | node:test | Yes (in `security-scan`) |
| root `scripts/` | 136 `*.test.cjs/mjs` (ops, deploy, staging, backup, landing) | `node --test` | Partly (`check:ops-security`, `check:server-switch`, `check:ci-supply-chain`, landing) |
| e2e | 17 Playwright specs (`tests/e2e`), 4 landing specs, 14 mobile e2e fixtures + Maestro flows | Playwright 1.60; Maestro | Landing only |
| load | k6 scripts 01 smoke, 02 load, 03 stress, 04 spike, 05 rag-chat, 06 multi-tenant, 07 release-100vu, 08 server-switch-candidate-100vu; `stress-test/mobile-v1` | k6 | Contract/parse only |

Coverage governance (`coverage-governance.json`, 2026-11-06): ratchet baselines backend lines **49.99 %**, frontend **14.07 %**, god-dashboard **24.55 %**; long-term target 80 %; patch rule 80 % lines (critical paths such as `tenantPrisma`, `auth`, `csrf`, `facilityResolver`, `tenantResolver`, workers bootstrap 90 %). `backend/src/index.ts` is excluded from coverage.

---

## 10. Observability

* **Logging**: winston (`config/logger.ts`), JSON in production, requestId/tenant/user context, **PII and secret redaction** (key-pattern based redaction of password/token/secret/cookie/csrf/otp/… and masking of emails, phones, IPs, addresses; email regex over free-form strings). Destinations: stdout (collected by Docker `json-file`, 10 MB × 5 per `bootstrap-host.sh`) and, with `LOG_TO_FILE=true` (default in compose), files under `LOG_DIR=/app/logs` **inside the container filesystem (no volume)** → lost on container recreate (every deploy). No log shipping found.
* **Error tracking**: Sentry (`@sentry/node ^10`, `@sentry/react`/`browser`; `sendDefaultPii: false`, `tracesSampleRate` 0.2 in production, release = `NERYTH_RELEASE_SHA`), DSN optional (`SENTRY_DSN`, `VITE_SENTRY_DSN`); in-DB `errorTrackingLog` fed by `errorTracker` and `POST /error-report`, retention job `error-tracking-retention`.
* **Health/metrics**: `GET /api/health`, `/api/health/ready` (core request-plane readiness incl. revocation store), `/api/health/live`, operator-only `/api/health/detailed` (same guards as the other operator reads, plus `security.read`). Compose healthchecks on db, redis, clamav, backend (wget `/api/health/live`), worker (ready-file). **Caddy/`frontend` has no healthcheck.** No Prometheus/OpenTelemetry/StatsD dependency exists; no metrics endpoint.
* **Alerting**: `scripts/monitor.sh` (every 5 min) checks containers, ClamAV, release identity (SHA + image IDs), API, frontend, landing headers, service-worker headers, disk (warn >80 %, fail >90 % of `/`), memory (<10 % available fails), TLS expiry (<7 d), BullMQ queue lag/failed counts, ClamAV signature age, SendGrid monitor freshness, backup/WAL/PITR freshness, Sentry probe URL; on failure sends mail through a **local** `mail`/`sendmail` transport to `ALERT_EMAIL_TO`, and sends an **independent uptime heartbeat** to `INDEPENDENT_UPTIME_HEARTBEAT_URL` when public checks pass. `scripts/record-monitor-alert-evidence.sh` records alert-delivery evidence required by `install-production-schedules.sh`.

---

## 11. Architectural findings

Severity is the auditor's estimate of operational/architectural risk, not exploitability. Effort: S ≤ 1 day, M ≤ 1 week, L > 1 week.

### ARCH-01 — `main` is stale; production identity is unprovable from the repo (High · M–L)
* **Evidence:** §0. `main`=`ee017840` (2026-10-04) is 686 commits behind HEAD; the only production-tagged SHA `ddf6b543` (2026-08-23) is on `codex/wal-retention-20260823`, merged into neither; README says a third SHA on a retired origin; `BRANCHING.md` lists "exactly three active branches" (now 8+ remote branches).
* **Impact:** No single ref answers "what is running". `deploy.sh`'s ancestry guard can block the HEAD line if the host is still on `ddf6b543`; 43 commits of server-switch/WAL hardening exist only on the tagged branch; new engineers or tooling that trust `main` (as `CLAUDE.md`/`README` imply) work against code 686 commits old. Dependabot PRs target `main`.
* **Recommendation:** (1) Read the host marker (checklist in `INFRASTRUCTURE.md`). (2) Decide the integration line, reconcile the 45 `ddf6b543` commits into it (cherry-pick/diff review, esp. `wal-archive.sh`), tag the result `production/<host>/<date>-<sha>`. (3) Merge to `main` (or rename the line to `main`), delete stale branches behind archive tags, refresh `BRANCHING.md`/`README` status. (4) Make `deploy.sh` print and require the tag.

### ARCH-02 — Everything on one VPS; no isolation between app, data, builds and backups (High · L)
* **Evidence:** `docker-compose.prod.yml` (all services one host/one bridge network); `deploy.sh` builds on the host (`build --no-cache`, needs 20 GB free); only backend/worker/clamav have limits (2 G/2 G/3 G); `db`, `redis`, Caddy have none; Postgres started with defaults + archive flags only; `DATABASE_URL` has no `connection_limit`; runbook L164: "KVM 4 … has no numeric CPU/RAM/disk floor"; uploads, pgdata, WAL spool, Redis AOF, Caddy certificates, local backup sets, rollback images share one disk.
* **Impact:** One host failure = full outage and potential loss of data + local backup copies together; builds/ClamAV/AI-PDF (Chromium) compete with Postgres for RAM/IO; OOM or disk-full on any component is host-wide; deploy recreates the single backend and Caddy containers (brief downtime, no blue/green).
* **Recommendation:** Set explicit numeric capacity floor and compose limits for `db`/`redis`; tune Postgres (`shared_buffers`, `max_connections`, `connection_limit` in URLs); move image builds off the host (CI → registry → pull by digest); plan a warm standby or at least tested restore-to-new-host (see ARCH-03); put uploads on object storage (code path exists: `STORAGE_PROVIDER=s3`).

### ARCH-03 — Backup/DR design depends on one personal Mac and omits PITR in "zero-cost" mode (High · M)
* **Evidence:** `.env.production.example`: `BACKUP_OFFSITE_MODE=owner-mac-pull`, `NERYTH_SCHEDULE_OWNER=legacy-cron` ("Provider-backed WAL/PITR timers stay uninstalled"); `reconcile_cron` installs only backup every 6 h (`15 */6 * * *`) + monitor; `docs/runbooks/zero-cost-customer-pilot.md` L100–125 (LaunchAgent on a FileVault owner Mac pulls every 30 min; recovery key only in that Mac's keyring); `server-switch-runbook.md` L8–16 ("Logical backup is not WAL/PITR recovery … owner-Mac cutover is NO-GO"); master plan target RPO ≤1 h/RTO ≤4 h (`neryth_server_switch_plan.md` L7); no completed restore drill or `pitr-drill` evidence file exists in the repo (README L45 lists "signed backup/restore rehearsal" as incomplete; `docs/reports/evidence/` holds only a mobile preflight JSON).
* **Impact:** Effective RPO is hours not 1 h; the only off-host copy and the only decryption key sit on a single laptop (single person, single device); the compose still runs `archive_mode=on` with a WAL spool that nothing uploads in this mode (disk growth bounded only if `pitr-local-rotate` runs — it is a systemd-timer unit, not part of legacy cron; `monitor.sh` fails if it is not fresh).
* **Recommendation:** Establish and rehearse one restore (DB + uploads) into a clean host and record the receipt; second off-site copy (any paid/free object store under an independent key); second custodian for the recovery key; choose one schedule owner (systemd) and verify WAL spool accounting on the host.

### ARCH-04 — API process is also scheduler and realtime hub; two job systems; cannot scale horizontally (Medium · M–L)
* **Evidence:** `index.ts` starts pg-boss (9 cron jobs), mobile sync recovery, login-attempt purge and boot-time timers in the API; `workers/index.ts` starts only the 4 BullMQ workers; socket.io has no adapter and keeps in-memory registries; rate-limit stores are per-process memory; L1 user cache in memory.
* **Impact:** A second API replica would duplicate in-process timers and split realtime/rate-limit state; the API/worker split in compose suggests a separation that does not exist for scheduled work; two queue technologies (Redis + Postgres) double the failure modes and monitoring surface.
* **Recommendation:** Move pg-boss/timers to the worker service (or a dedicated `scheduler`), add Redis rate-limit store and socket.io Redis adapter before any scale-out; consolidate on one queue system when convenient.

### ARCH-05 — Tenant isolation is an opt-in application-layer allow-list with no database backstop (High · M)
* **Evidence:** `config/tenantPrisma.ts` `TENANT_SCOPED_MODELS` (90 names) vs 93 models with `companyId` (8 absent, §5); no Postgres RLS in 75 migrations; `CLAUDE.md` "Things to NOT touch" locks `tenantResolver.ts`; CI lints cover raw SQL and upserts only.
* **Impact:** Adding a model with `companyId` and forgetting the list silently yields cross-tenant reads/writes; any raw query or non-extended client (`prisma` import) bypasses scope.
* **Recommendation:** Generate the list from the schema and add a test that fails when a `companyId` model is neither listed nor explicitly exempted; ban direct `prisma` imports outside an allow-list via lint; evaluate RLS with `SET LOCAL app.company_id` for defence in depth (needs DB-audit sign-off).

### ARCH-06 — Documented request pipeline differs from the real one; facility gating is per-route (Medium · S/M)
* **Evidence:** §3.3. Also: every route is mounted twice (`/api/v1/*` and legacy `/api/*`), forcing duplicated limiter mounts (`index.ts` L471–504) and a past brute-force bypass (comment above L471, "P1 fix … /api/v1 bypass").
* **Impact:** Reviewers and agents rely on `CLAUDE.md`'s chain; rate-limit-after-parse and tenant-before-auth ordering are security-relevant; per-route facility gating is easy to omit on new modules.
* **Recommendation:** Update `CLAUDE.md`/`AGENTS.md`; move the dedicated auth limiters before `express.json`/DB-touching middleware; add a route-manifest test asserting each tenant route declares auth + role + facility policy; deprecate the unversioned mount with a date.

### ARCH-07 — `god-dashboard/` is an orphaned second admin UI (Medium · S/M)
* **Evidence:** §1.1 #9; the main SPA already contains `pages/admin/*`; god-dashboard CLAUDE.md stale; hooks forbid agent edits; CI builds and covers it (24.55 % baseline).
* **Impact:** Unclear whether it is live, retired or duplicate; two auth models for admins (Bearer/persisted store vs cookie sessions with step-up); security fixes (e.g. `follow-redirects` overrides) are applied to a package that may never ship; ~87 tracked files and a CI test/coverage lane for it.
* **Recommendation:** Owner decision: retire (archive tag + delete) or give it a build/deploy path and align its auth with `adminAuth` cookies/step-up. Update its CLAUDE.md either way.

### ARCH-08 — Monorepo without workspaces (Medium · M)
* **Evidence:** 7 independent `package.json`/lockfiles (root, shared, backend, frontend, god-dashboard, mobile, zapier); root `install:all` installs root+shared+backend+frontend+mobile (omits god-dashboard and zapier); `@neryth/shared` is a `file:` dependency compiled via `postinstall`/`prebuild`/`pretest` (`tsc -p ../shared`), which forced `npm ci --ignore-scripts` workarounds in `Dockerfile.backend`; mobile `ensure:shared` re-installs shared if its zod is not 4.x; frontend does not declare shared; `Dockerfile.frontend` needs `--legacy-peer-deps` (ESLint 10 vs plugin peer range, comment stale — frontend now uses ESLint 9); root deps drift (see `DEPENDENCIES.md`: React 18 vs 19, Zustand 4 vs 5, react-router 7 vs 6, recharts 3 vs 2, Vite 7 vs 6, TypeScript 5.9 vs 6.0).
* **Impact:** Install order matters; CI/Docker need bespoke sequencing (CI had to add "install shared first" steps; branch `codex/ci-shared-prerequisite-20261004` exists unmerged); version drift between packages sharing contracts.
* **Recommendation:** Adopt npm workspaces (or pnpm) with a single lockfile and `engines` check; build `shared` as an explicit step (`tsc -b`) rather than lifecycle hooks; align shared libraries.

### ARCH-09 — Repository hygiene (Low–Medium · S)
* **Evidence:** 3 543 tracked files; `.git` 194 MB; `docs/` 124 MB incl. archived PNG mockups up to 8 MB each (`docs/archive/landing-page-pre-v7/img/**`); 8 tracked Office files (`docs/reports/*.docx|pptx`, `docs/marketing/*.pptx`); root-level plan/report artefacts (`V7.6_CLEANUP_PLAN.md` 156 KB, `V7.2_PLAN.md`, `V7.5_FEATURE_AUDIT.md`, `NERYTH_*.html` ×3, `neryth_server_switch_plan.{md,html}`, `design-qa.md`, `MANUAL_STEPS_CHECKLIST.md`, `DEPLOYMENT_CHECKLIST.md` (V6/Ollama era), `SECURITY_BUG_AUDIT_REPORT.md`); duplicate landing trees `landing_page/` (shipped, generated) and `landing_page_v7_animation_final_30_07/` (62 files, only referenced by a scope-check script); committed run output `backend/security-verification-results.json` (2026-05-12 run against production: 26 failed incl. 23 P0), `scripts/*-result.json` ×4, `scripts/*.ps1`; four agent-tool trees (`.claude`, `.codex`, `.agents`, `.superpowers`, plus `.conductor`, `.v8`, `.vscode`) = ~183 tracked files; `reports/conductor/**` tracked despite `.gitignore` rule; `docs/DEPLOYMENT.md` (Turkish title, DataHost-era steps, `--branch v7.6-cleanup`, contains demo account credentials); `.github/BRANCHING.md` lists absolute paths of the owner's workstation. `*.tsbuildinfo` is gitignored and **not** tracked (checked). Generated `landing_page/` is committed output.
* **Impact:** Noise and stale guidance for humans/agents; clone weight; risk that outdated docs (DEPLOYMENT, CHECKLIST, CLAUDE.md "V7.2") are followed; leaked demo credentials in docs.
* **Recommendation:** Move non-product artefacts to a docs repo/release assets; delete duplicate landing tree and committed result JSONs after review; one agent-tooling directory per tool in a `tools/` folder or separate repo; refresh/mark deprecated stale docs. (Nothing was deleted in this audit.)

### ARCH-10 — Deploy pipeline: host-built, manual, no registry, stale/floating bases (Medium · M)
* **Evidence:** §8.2; `Dockerfile.*` pin `node:22.13.0-alpine@sha256…` (a January-2025 patch release of Node 22, never auto-updated because it is digest-pinned) while `redis:7-alpine` is an unpinned tag; images are named locally (`neryth-app`), compared only through a host-local manifest; `deploy.sh` is 2 956 lines.
* **Impact:** No reproducible, signed artefact that CI tested is what runs; base-image security patches require manual digest bumps; build failures happen on production; 20 GB headroom requirement; any change to `deploy.sh` is high-risk.
* **Recommendation:** Build in CI, push to a registry by digest, deploy by pulling digests; add scheduled base-image refresh (Dependabot docker ecosystem or Renovate); pin `redis` by digest; keep `deploy.sh` rollback logic but shrink it behind a tested orchestrator.

### ARCH-11 — No staging environment; first non-test migration run is production (Medium · M)
* **Evidence:** §8.3; CI runs `migrate deploy` only against an empty DB; staging runbook "LIVE REHEARSAL NOT YET EXECUTED".
* **Impact:** Data-dependent migration failures (e.g. the "email quarantine" quiescence migrations that need writer stops) are discovered on production; the 2026-11-06 failed deploy + failed rollback is an example of such a failure class (invalid compose file).
* **Recommendation:** A cheap persistent staging (second small VPS or the owner rehearsal harness made routine) restored nightly from the latest backup; run `deploy.sh` there first (also serves as the restore drill for ARCH-03).

### ARCH-12 — Approval gate bound to a non-existent branch name; operational complexity (Medium · S–M)
* **Evidence:** `deploy.sh` L90 `RELEASE_APPROVAL_BRANCH="codex/Neryth_prod_12Aug"`; no such ref; ≈595 files under `scripts/` (≈136 test files) for ops; `package.json` `check:ops-security` and `check:server-switch` are 3 KB one-liners.
* **Impact:** The strongest deploy control (external signed approval + evidence + image manifest) is skipped for every real branch; bus factor and review burden of `deploy.sh` (2 956 lines) plus ~1 800 lines of bash in `scripts/lib`.
* **Recommendation:** Make the gate branch-agnostic (always on for production host) or remove it; document the actual control; reduce surface by deleting unused paths (`--bootstrap-empty-host` already tested separately).

### ARCH-13 — Observability gaps (Medium · M)
* **Evidence:** §10 — no metrics, no log shipping, file logs inside ephemeral container fs, Caddy has no healthcheck, alerting via host-local mail transport to one mailbox plus a heartbeat URL, Sentry optional (DSN empty by default), no on-call tooling beyond mail.
* **Impact:** Post-incident forensics lose logs on every deploy; capacity trends (DB connections, queue depth, latency) not observable; alert path is a single point of failure.
* **Recommendation:** Ship container logs off-host (Loki/Cloud provider/Sentry breadcrumbs), expose Prometheus metrics (`prom-client`) or at least a protected `/metrics`, add Caddy healthcheck and access logs, add a second alert channel (webhook/Telegram/Slack).

### ARCH-14 — Dev compose and developer docs have rotted (Low–Medium · S)
* **Evidence:** `docker-compose.yml`: `worker` runs `npm run worker` (no such script in `backend/package.json`); `db` uses `ankane/pgvector:pg16` with `-c shared_preload_libraries=pgvector` (pgvector is the `vector` extension and needs no preload — likely prevents Postgres from starting); `ollama/ollama:latest`; obsolete `version: "3.9"`; mounts Prisma migration folders into `docker-entrypoint-initdb.d`; `CLAUDE.md` describes DB access "via SSH tunnel to localhost:5433 (`scripts/db-tunnel.sh`)" while `bootstrap-host.sh` sets `DisableForwarding yes`/`AllowTcpForwarding no`.
* **Impact:** New developer cannot follow documented paths; the documented tunnel cannot work on a bootstrapped host.
* **Recommendation:** Fix or delete dev compose; update setup docs; document the supported DB-access method (SSH `-J`/`docker exec`).

### ARCH-15 — "Things to NOT touch" and agent guardrails conflict with needed change (Low · S)
* **Evidence:** `CLAUDE.md`: compose/Dockerfile/Caddyfile "Infrastructure stable", `tenantResolver.ts`, test infrastructure, `god-dashboard/` are blocked for agents by `.claude/hooks/pre-tool-use.sh` (mirrored in `.codex/hooks`), yet the compose file changed in PRs #20, #23, #24 within the last month and ARCH-05/07 recommendations require touching tenant code and god-dashboard.
* **Impact:** The guardrail is advisory for humans but blocks agent-driven remediation; guidance ("stable") is false.
* **Recommendation:** Replace the blanket block with CODEOWNERS + required reviewers for those paths; update `CLAUDE.md`.

### ARCH-16 — Quality gates are uneven (Medium · M)
* **Evidence:** §8.1/§9 — backend 49.99 %, frontend 14.07 % line coverage baselines; e2e and load out-of-band; `security-scan` not a prerequisite of `build`; `docker` job builds without scanning; Dependabot covers only GitHub Actions (7 npm manifests unmanaged); CI triggers only for PRs into `main`.
* **Impact:** Large parts of the frontend are effectively untested; regression and dependency-advisory handling is manual (the repo has many hand-written `overrides` for advisories).
* **Recommendation:** Add npm ecosystems to Dependabot/Renovate; make `security-scan` a required check; run Playwright smoke on PRs against the CI stack; extend `pull_request` trigger to all base branches.

---

## 12. Facts requiring host verification (summary)

Full commands are in `INFRASTRUCTURE.md` §12: running SHA and image digests vs compose; `deployed-sha` marker vs git HEAD on host; schedule owner (systemd vs cron) and timer state; open ports/UFW/Docker iptables chain; effective `sshd` config; unattended-upgrades state; disk/memory; certificate expiry; last backup marker, size and off-site acknowledgement; Postgres version/settings/connections/WAL spool size; Redis auth; `.env` mode/owner and non-secret flags (`CUTOVER_WRITE_MODE`, `BACKUP_OFFSITE_MODE`, `NERYTH_SCHEDULE_OWNER`, `STORAGE_PROVIDER`, `AI_ENABLED`, `SENTRY_DSN` presence); whether `god-dashboard` is served anywhere; whether Compose 2.40/Docker versions match; whether the owner-Mac LaunchAgent is pulling.
