# Neryth security audit: application vulnerabilities, dependencies/secrets, in-repo infra

Slice: app vulns (Scope A), deps/secrets (Scope B), in-repo infra config (Scope C).
Repo: neryth-audit-20261114.nosync, branch audit/full-system-audit-20261114 @ 53d6ee9f. Date: 2026-11-14.
Method: static analysis only; no requests to production, no SSH. Nothing in the tree was modified.
Secret values are never reproduced. Findings on Caddyfile / docker-compose.prod.yml / Dockerfile.* are marked
REQUIRES APPROVAL because CLAUDE.md lists them as "do not touch".

Overall: the code base is clearly hardened (many prior-audit fixes verified still in place, see section 3). No
Critical and no High finding. No live secret found. The most important items are the origin-bypass design
(INF-01), container hardening (INF-02), a stale Node base image (DEP-01), CI not running on the real integration
line (DEP-02), and the seed script's known platform-admin credential (APP-01).

## 1. Scanner results summary

| Tool | Ran? | Raw count | After triage | Notes |
|---|---|---|---|---|
| gitleaks detect (git history, redacted) | Yes, 2278 commits, 84.99 MB | 108 | 0 live secrets | All hits are test fixtures (`*.test.*`, `__fixtures__`), doc/runbook placeholders (`MANUAL_STEPS_CHECKLIST.md`, `docs/runbooks/*`), or code identifiers (`S3_SECRET_ACCESS_KEY || ''`, `configuredKeys.length === ...`, jar checksums in `scripts/mobile-e2e/android-release-scan.mjs`, a SQL `cutover_key` literal). Only credential-like value of interest: demo passwords in `backend/prisma/seed.ts` (see APP-01). `.gitleaksignore` only whitelists synthetic test fingerprints. |
| gitleaks dir (working tree) | Yes | 85 | 0 | Same set as history (minus removed files). |
| semgrep p/owasp-top-ten + p/nodejs + p/typescript | Yes (registry reachable) on backend/src, frontend/src, god-dashboard/src, shared, scripts, landing_page (1261 files, tests excluded) plus mobile/src, mobile/plugins (189 files) | 12 + 0 | 1 real (Low), 11 false positive/benign | 4x `gcm-no-tag-length` (`utils/encryption.ts:61` real Low = APP-06; `mobileAttachmentService.ts:228`, `mobilePushProviders.ts:272` length-checked, `mobileTokenService.ts:265` HMAC-gated: benign); 1x `express-res-sendfile` `index.ts:536` (path is HMAC-signed and base-path guarded: FP); 6x `direct-response-write` (`documents.ts:572/638`, `manuals.ts:1300`, `maintenance.ts:712` are Buffers with fixed/allowlisted type: FP; `qrCodes.ts:124/161` real Low = APP-07); 1x `raw-html-format` `scripts/landing/templates/legal.mjs:10` (build-time, every value escaped: FP). Semgrep reported 23 scan errors (parse/timeouts); I did not examine which files, so coverage is not 100%. |
| trivy fs (secret + misconfig) | Yes, with `--skip-check-update` (embedded checks) | 0 secrets, 7 misconfig | 2 relevant | `Dockerfile.frontend` DS-0002 (runs as root: true, Caddy image; INF-02), DS-0026 no HEALTHCHECK x4 (Low, compose has healthchecks for backend/worker/db/redis/clamav but not frontend); `backend/scripts/ai-eval-runner.Dockerfile` DS-0002/DS-0025 (non-production tooling image, Optional). Trivy does not parse docker-compose, so compose was reviewed manually. |
| trivy fs (vuln scanner) / `trivy config .` | **Could not run** (vuln); config covered by the misconfig run above | n/a | n/a | Vulnerability DB download from mirror.gcr.io failed in the sandbox with `x509: OSStatus -26276` (TLS inspection by the sandbox proxy, Go uses the macOS trust store). Not presented as clean. Compensated by `npm audit` for npm packages, but OS/Node/Chromium/Alpine layers of the images were NOT scanned (see DEP-01). |
| npm audit --omit=dev: root | Yes | 0 | 0 | |
| npm audit --omit=dev: backend | Yes | 5 (2 low, 3 moderate) | 0 reachable | archiver/readdir-glob/minimatch (GHSA-g3hv-75wg-m249), fast-xml-parser via @aws-sdk (GHSA-474x-hrwr-fgx4). See DEP-03. |
| npm audit --omit=dev: frontend | Yes | 0 | 0 | |
| npm audit --omit=dev: god-dashboard | Yes | 2 moderate | 0 reachable | react-router 6.30.6 (open redirect via backslash, SSR hydration). DEP-04. |
| npm audit --omit=dev: shared | Yes | 0 | 0 | |
| npm audit --omit=dev: mobile | Yes | 17 (8 low, 9 moderate) | 0 shipped | All in Expo CLI/config tooling, jest, node-forge, glob, minimatch: build/dev-time. DEP-05. |
| npm audit --omit=dev: zapier-integration (extra) | Yes | 0 | 0 | |
| Critical/High advisories (any package) | n/a | 0 | 0 | Dev dependencies were not audited (`--omit=dev` as instructed). |

## 2. Findings

Severity counts: Critical 0, High 0, Medium 5, Low 20 (items labelled Optional are inside Low).

### Application (APP)

#### APP-01 Medium, Potential (needs verification): seed script creates a platform admin with a password committed to git
- Component: `backend/prisma/seed.ts:13-24` (PLATFORM_ADMIN `platform.admin@neryth.com`, hard-coded bcrypt input), also demo tenant admins at `:64-70`, `:222-265`; the password is printed to the console at `:31`. `prisma.seed` is wired in `backend/package.json:125`. History: present since commit 88abb75b. `.dockerignore` excludes `backend/prisma/seed.ts` from images, which is good.
- Preconditions: someone runs `prisma db seed` / `ts-node prisma/seed.ts` against the production database (no `NODE_ENV` or host guard exists in the file; only line 593 reads `SEED_PLATFORM_OWNER_PASSWORD` for a newer path). Admin login also needs TOTP/WebAuthn, which lowers but does not remove the risk.
- Impact: a cross-tenant platform admin account with a password that is public to anyone with repo access.
- Root cause: dev convenience seed with static credentials and no production guard.
- Smallest fix: in `seed.ts` main(), `if (process.env.NODE_ENV === 'production') throw new Error('seed is dev-only')`, and take the platform admin and demo passwords from env (generate random per run, never print). Owner action: confirm on production that no `platform.admin@neryth.com` row exists or that its credential was rotated.
- Regression test: extend `scripts/check-ops-security.cjs` (contract checks run by CI `check:ops-security`) with an assertion that `seed.ts` contains a production guard and no literal password strings.

#### APP-02 Low, Architectural risk: PDF renderer runs Chromium `--no-sandbox` with JS on, no request filtering, raw-HTML job type
- Evidence: `backend/src/services/reporting/pdfGenerator.ts:78-99` (`--no-sandbox`, `page.setContent(htmlContent)` with default JS enabled, no `setRequestInterception`), `:147` (`<img src="${companyLogo}">` not escaped in the header template), `backend/src/workers/pdfWorker.ts:85-87` (`reportType === 'custom'` renders `jobData.htmlContent` verbatim), Chromium installed in the production image (`Dockerfile.backend` production stage `apk add ... chromium`).
- Reachability: `schedulePDFGeneration` (`backend/src/queues/index.ts:367`) has no caller outside the module, and the reports route builds HTML with `escapeHtml` (`reportExporter.ts:256-320`), so there is no user-controlled path today. It becomes exploitable (SSRF to `backend:3001`/Redis/metadata, local file read) if a future route enqueues `custom` HTML/`companyLogo`, or if an attacker can write to the Redis queue.
- Smallest fix: in `generatePDF`, `await page.setJavaScriptEnabled(false)`; `page.setRequestInterception(true)` and abort every request whose URL does not start with `data:`; escape `companyLogo` (`escapeHtml` + require `data:image/` prefix); drop the `custom` branch in `pdfWorker.ts:85` or restrict it to server-built HTML.
- Regression test: extend `backend/src/services/reporting/pdfGenerator.test.ts`.

#### APP-03 Low, Confirmed: certificate/survey/compliance `documentUrl` accepts any scheme and is rendered as a link
- Evidence: validators `backend/src/middleware/validators.ts:755` and `:792-796` (string, max 1000 only), `backend/src/routes/compliance.ts:226`; rendered at `frontend/src/pages/CertificateDetail.tsx:406` and `frontend/src/pages/SurveyDetail.tsx:554` as `<a href={...} target="_blank" rel="noopener noreferrer">`. `sanitizeInput` strips `javascript:` (`middleware/sanitize.ts` `XSS_PATTERNS`) but the filter is a denylist (not tab/newline-in-scheme aware).
- Preconditions: user with certificate/survey create or update permission plants the value; another user clicks it. The app CSP (`script-src 'self' 'nonce-...'`, no `unsafe-inline`, backend `index.ts:110-135` and Caddy header) blocks `javascript:` navigation in current browsers, so the practical impact is a phishing/arbitrary-link vector inside the tenant.
- Smallest fix: validate with `body('documentUrl').optional({nullable:true}).matches(/^(https:\/\/|uploads\/)/i)` in the three validators (the create form currently writes `uploads/<name>`, `CertificateCreate.tsx:193`).
- Regression test: extend `backend/src/middleware/validators.test.ts`.

#### APP-04 Low, Confirmed: Socket.IO accepts any origin; the comment that auth validates origin is false; token also accepted in the query string
- Evidence: `backend/src/socket/socketServer.ts:470-473` (`cors: { origin: '*', credentials: true }`, comment "Actual CORS validation happens in auth middleware"), `:484-485` (`handshake.auth.token || handshake.query.token`); there is no `allowRequest` or Origin check anywhere in `socket/`.
- Impact: authentication is a bearer token in the handshake payload, not an ambient cookie, so cross-site WebSocket hijacking is not directly exploitable. Query-string tokens land in Cloudflare/proxy URL logs.
- Smallest fix: set `cors.origin` to the same allow-list logic as `index.ts:265-326` (or `allowRequest` that checks `req.headers.origin`), and remove the `handshake.query.token` fallback once clients send `auth.token`.
- Regression test: extend `backend/src/socket/socketServer.test.ts`.

#### APP-05 Low, Confirmed: 10 MB JSON parsed pre-authentication while the effective cap is 500 KB
- Evidence: `backend/src/index.ts:365` `express.json({ limit: '10mb' })` runs before `validatePayloadStructure` (`middleware/sanitize.ts`, 500,000 char cap and depth 10) and before `sanitizeInput` (which does `JSON.stringify(req.body)` plus regex scans). Caddy sets no `request_body max_size` (Caddyfile has no such directive).
- Impact: unauthenticated CPU/memory amplification (parse + stringify + regex of up to 10 MB per request) before any rate-limit key is known; per-IP limiter helps but is keyed after tenant resolution.
- Smallest fix: `express.json({ limit: '600kb' })` for the non-mobile parser (mobile has its own contract parser, `index.ts:364`). Multipart uploads are unaffected (multer).
- Regression test: extend `backend/src/middleware/sanitize.test.ts` (413 above the cap).

#### APP-06 Low, Confirmed: AES-GCM decrypt does not pin auth-tag or IV length
- Evidence: `backend/src/utils/encryption.ts:61-70` (`createDecipheriv('aes-256-gcm', key, iv)` with `tag` taken from the stored string, lengths unchecked); same pattern `backend/src/services/mobileAttachmentService.ts:228-232` (DB-stored value). Other GCM sites check `tag.length === 16` (`mobilePushProviders.ts:272`) or are HMAC-gated first (`mobileTokenService.ts:259-265`).
- Impact: a truncated-tag forgery needs write access to the DB column (webhook secrets, Zapier/integration secrets), where an attacker could simply store a plaintext secret (legacy plaintext is accepted by `decryptSecret`, line 54). Hence Low.
- Smallest fix: `createDecipheriv(..., { authTagLength: 16 })` and reject `iv.length !== 12 || tag.length !== 16` in both decrypt functions.
- Regression test: extend `backend/src/utils/encryption.test.ts`.

#### APP-07 Low, Confirmed: authenticated QR image responses marked `Cache-Control: public`
- Evidence: `backend/src/routes/qrCodes.ts:122-124` and `:159-161` (`public, max-age=86400`) on routes guarded by `authenticate` (`:91`, `:136`); this overrides the global `no-store` set for `/api` at `index.ts:471`.
- Impact: a shared cache (corporate proxy, or a Cloudflare cache rule if one is ever added) may serve a tenant-scoped image to another user. The QR only encodes a non-secret scan URL, so exposure is minor.
- Smallest fix: change both to `private, max-age=86400`.
- Regression test: extend `backend/src/routes/qrCodes.test.ts` (assert header).

#### APP-08 Low, Potential: queue-admin routes are dead today and would be cross-tenant if "fixed" naively
- Evidence: `backend/src/utils/bullboard.ts:348-360` mounts `/admin/queues` (Bull Board) and `/api/admin/queues/:queueName/{retry-failed,clean-completed,pause,resume}` protected only by `requireRole('ADMIN')`, which is the tenant role, with no `authenticate` before it (`requireRole` returns 401 when `req.user` is unset). Mounted at `index.ts:556` after `app.use('/api', notFoundHandler)` (`:553`), so the `/api/*` variants are shadowed by the 404 handler; Caddy does not proxy `/admin/queues`.
- Risk: queues are global (all tenants' job payloads). If someone later adds `authenticate` to make these routes work, any tenant ADMIN could read/pause every tenant's jobs.
- Smallest fix: delete `mountBullBoardRoutes(app)` (`index.ts:556`) or guard with `authenticateAdmin` + platform role.
- Regression test: extend `backend/src/routes/index.test.ts` (assert 404/401 for `/api/admin/queues/*`).

#### APP-09 Low, Optional: admin list endpoints pass raw `req.query` values to Prisma `where`
- Evidence: `backend/src/routes/godDashboard.ts:211-213`, `:554-556`, `:631`, `:960-961`. Express `qs` can deliver objects (`?status[not]=x`) that Prisma interprets as filter operators.
- Impact: bounded to authenticated platform admins (already cross-tenant); tenant routes sampled validate with express-validator (`measurements.ts:25-27` etc.) and are not affected.
- Smallest fix: coerce with `String(...)` or validate with `query().isString()` in those handlers.
- Regression test: extend `backend/src/routes/godDashboard.authorization.test.ts`.

#### APP-10 Low, Confirmed (CORS config only): scheme-blind origin matching and DB lookup before rate limiting
- Evidence: `backend/src/index.ts:284-287` wildcard branch uses `origin.endsWith('.' + domain)` (accepts `http://x.domain`), `:309-314` any unknown Origin triggers `prisma.tenantDomain.findFirst`, and the CORS middleware (`:326`) runs before `generalLimiter` (`:472`). Production allow-list is exact origins (`.env.production.example:69`, wildcard not used), so only the DB path is live.
- Impact: unauthenticated request with random `Origin` headers causes one DB query per request ahead of rate limiting; custom-domain match also accepts `http://`.
- Smallest fix: require `new URL(origin).protocol === 'https:'` for the DB branch and cache negative lookups for 60 s (in-memory Map).
- Regression test: extend `backend/src/index.checkDomain.test.ts`.

#### APP-11 Low, Optional: path-traversal filter in `sanitize.ts` is not recursive
- Evidence: `backend/src/middleware/sanitize.ts` `PATH_TRAVERSAL_PATTERN = /(\.\.[/\\])+/g` applied once, so `....//` becomes `../`. No file-path sink consumes sanitized request strings (storage keys are server-generated and path-guarded, `services/storageService.ts:633-636`, `:777-780`), so this is defense-in-depth only. Fix if desired: loop until stable, or drop the filter.

### Dependencies and secrets (DEP)

#### DEP-01 Medium, Potential (needs verification): Node base image pinned at 22.13.0 (Dec 2024)
- Evidence: `Dockerfile.backend:2` and `:32` (`node:22.13.0-alpine@sha256:...`), `Dockerfile.frontend` builder stage, CI `env.NODE_VERSION: '22.13.0'` (`.github/workflows/ci.yml:14`). Digest pinning is enforced by `scripts/docker-image-base-pinning.test.cjs`, so the image does not move on its own.
- Impact: Node 22.x security releases since 22.13.0 (HTTP/2, permission model, crypto, HTTP parser issues were fixed in 22.13.1 and later 22.x) and Alpine/openssl/chromium patch levels are not picked up. The backend is a directly reachable HTTP server behind Caddy. I could not confirm exact CVE applicability because the Trivy vuln DB was unavailable.
- Smallest fix (REQUIRES APPROVAL: Dockerfile): bump both Dockerfiles and `NODE_VERSION` to the current 22.x LTS digest in one PR; update the digest test fixture; run `trivy image` on the built images in CI.
- Regression test: `scripts/docker-image-base-pinning.test.cjs` (already fails on unpinned images); add a "Node >= X" floor assertion there.

#### DEP-02 Medium, Potential (needs verification): CI does not trigger on PRs to the real integration line
- Evidence: `.github/workflows/ci.yml:3-7` (`push: [main, develop]`, `pull_request: branches: [main]`). The audited branch is the tip of `codex/security-phase0-20261028`, 686 commits ahead of `main`; PRs such as #27 merge into it. `.github/BRANCHING.md` says `main` is the only integration branch, which contradicts the repo state.
- Impact: if those PRs target a non-`main` base, none of the tests, raw-SQL scope lint, ops-security contract, npm audit or Trivy jobs run before merge. I did not verify the PR base (no GitHub access).
- Smallest fix: add the integration branch to `pull_request.branches` and `push.branches` (or retarget PRs to `main`). Owner should also confirm GitHub branch-protection requires these checks.
- Regression test: `scripts/ci-supply-chain.contract.test.cjs` (add an assertion on the workflow trigger list).

#### DEP-03 Low, Confirmed but not reachable: backend advisories
- `archiver` -> `readdir-glob` -> `minimatch` (GHSA-g3hv-75wg-m249, moderate): `archiver` is only used with `archive.append(buffer, {name})` (`routes/qrCodes.ts:213-223`), no glob over user input. `fast-xml-parser` (GHSA-474x-hrwr-fgx4, low) via `@aws-sdk/xml-builder` parses XML from our own S3/B2 endpoint only.
- Minimal upgrade: `npm update @aws-sdk/client-s3` (fix available) and `npm update minimatch` transitive via `archiver`. Do NOT apply npm's suggested `archiver@7.0.1` (it is a downgrade from the installed 8.0.0).

#### DEP-04 Low, Confirmed but not reachable: god-dashboard `react-router` 6.30.6
- GHSA-wrjc-x8rr-h8h6 (open redirect via backslash in `<Link>`/`navigate`) needs a user-controlled `to`; navigations in `god-dashboard/src` are static (`Router.tsx:20`). GHSA-337j-9hxr-rhxg is SSR-only; this is a pure SPA. Also `god-dashboard/` is not built into any deploy image (not referenced by `Dockerfile.frontend`/Caddyfile; the admin UI is served from `frontend/` via the `admin.` host switch, `frontend/src/App.tsx:96`). Fix: bump to a patched 6.x/7.18.5 when convenient (god-dashboard is owner-edit only per its CLAUDE.md).

#### DEP-05 Low, Optional: mobile npm advisories are build tooling
- 17 low/moderate (node-forge, glob, minimatch, deepmerge, jest chain, @expo/cli). None ship in the app bundle. Fixes ride the next Expo SDK bump (npm's suggested `expo@52.0.49` is a downgrade from the installed SDK 57 line, ignore it).

#### DEP-06 Low, Confirmed: CI/dependency hygiene gaps
- `.github/dependabot.yml` covers only `github-actions`; no `npm` (root, backend, frontend, god-dashboard, mobile, shared, zapier) or `docker` ecosystems, which is how DEP-01 went stale. CI `security-scan` job audits backend, frontend and zapier only (`ci.yml` "Backend/Frontend npm audit", "Zapier ... audit"); god-dashboard, mobile, shared are not audited; Trivy runs `fs` only with `ignore-unfixed: true`, no image scan, no gitleaks/semgrep/CodeQL. Fix: add npm + docker ecosystems to `dependabot.yml`; add `npm audit --omit=dev --audit-level=high` for god-dashboard/shared; add a gitleaks step. Test: `scripts/ci-supply-chain.contract.test.cjs`.
- Positive: all actions are pinned by SHA, `permissions: contents: read`, `persist-credentials: false`, no `pull_request_target`, no secrets referenced in PR-triggered jobs (only `github.token`).

#### DEP-07 Low, Optional: dev tooling supply chain
- `.mcp.json` runs `npx -y @modelcontextprotocol/server-*` unpinned (postgres, github, filesystem) and wires a Postgres MCP to `NERYTH_DATABASE_URL` (SSH tunnel to the production database per CLAUDE.md). A malicious package version or a prompt-injected agent would have production DB reach from a developer machine. Pin versions; point the Postgres MCP at a read-only role or a restored copy.

#### Secrets-in-tree result (no finding)
No real secrets in tracked files. `.env*.example` files contain only empty values or obvious placeholders (`sk-proj-REPLACE_ME`, `your-super-secret-jwt-key-...`, `your_secure_database_password`); `.env.phase2.example` has `ALLOWED_ORIGINS=*` as an example value (not used by prod compose, Optional cleanup). `frontend/.env.development` is tracked and contains only `VITE_API_URL=http://localhost...`. `.gitignore` ignores `.env`, `.env.*` (except `*.example`), `.claude/settings.local.json`, backups, uploads. No `.pem/.key/.p12/.jks/.p8` files tracked. `.dockerignore` excludes `.env*`, backups, `*.dump*`, seed.

### Infrastructure (INF) (all Caddyfile/compose/Dockerfile items REQUIRE APPROVAL)

#### INF-01 Medium, Architectural risk: origin gate trusts Cloudflare IP ranges only (no Authenticated Origin Pulls / shared secret)
- Evidence: `Caddyfile:150-175` snippet `cloudflare_origin_only` (`not remote_ip <CF ranges>` then `abort`) imported by the apex, `www`, `app.` and wildcard sites. The `:443` on-demand site (custom domains) is intentionally open (`Caddyfile` section 4). Host firewall allows 80/443 from anywhere (`scripts/bootstrap-host.sh:628-629`, `:654-655`).
- Exploit precondition: attacker has a Cloudflare account (free). Any Cloudflare customer's zone/Worker can connect to the origin IP from a Cloudflare address with `Host: app.neryth.com`, so the connection passes the IP check while skipping Neryth's own zone rules (WAF, rate-limit rules, Turnstile enforcement, bot management). The origin IP must be known (DNS history, cert transparency does not reveal it, but scanners do).
- Impact: Cloudflare-layer protections become advisory. App-level limiters (`index.ts`) still apply, and Caddy overwrites the client IP headers (`Caddyfile:122-130`, `trusted_proxies_strict`), so IP spoofing is not possible.
- Smallest fix (proposed diff, REQUIRES APPROVAL): add a secret request header injected by a Cloudflare Transform Rule, checked in the same gate:
```
(cloudflare_origin_only) {
    route {
        @direct_origin not remote_ip <existing ranges>
-       abort @direct_origin
+       @no_secret not header X-Neryth-Origin-Auth {$CF_ORIGIN_AUTH_SECRET}
+       abort @direct_origin
+       abort @no_secret
    }
}
```
  (or enable Cloudflare Authenticated Origin Pulls with a per-zone client certificate: `tls { client_auth { mode require_and_verify; trust_pool file /etc/caddy/origin-pull-ca.pem } }`; per-zone cert is required, the shared Cloudflare CA does not stop other tenants). Add `CF_ORIGIN_AUTH_SECRET` to compose `frontend.environment`. Optional layer: restrict host firewall 80/443 to Cloudflare CIDRs in `scripts/bootstrap-host.sh` `neryth-docker-firewall` (breaks non-Cloudflare custom domains, so only if those are not used).
- Regression test: `scripts/check-ops-security.cjs` (assert gate contains the secret check).
- Note: hard-coded Cloudflare CIDR list matches the published list as of my knowledge; stale ranges would silently drop legitimate traffic, so refresh quarterly.

#### INF-02 Medium, Confirmed: container hardening applied only to ClamAV; flat network puts the public Caddy next to Postgres/Redis
- Evidence: `docker-compose.prod.yml` `clamav` has `read_only`, `cap_drop: ALL`, `no-new-privileges`, non-root; `backend`, `worker`, `frontend`, `db`, `redis` have none of those, no `pids_limit`, no CPU limits, restart `always`. All services share one bridge network `internal` (not `internal: true`). `frontend` is Caddy running as root (Trivy DS-0002 on `Dockerfile.frontend`), internet-facing, and holds `DNS_API_TOKEN` (Cloudflare API token). `worker` runs Chromium with `--no-sandbox` (APP-02). Positives: no DB/Redis port published, images digest-pinned except redis, backend/worker run as `USER node` (`Dockerfile.backend`), memory limits on backend/worker/clamav.
- Impact: a Caddy or Chromium compromise gets root-in-container (no cap drop) and direct L3 access to Postgres, Redis, ClamAV; Cloudflare DNS token theft allows issuing certs for the zone.
- Smallest fix (proposed diff, REQUIRES APPROVAL):
```
 services:
   backend:
+    security_opt: ["no-new-privileges:true"]
+    cap_drop: [ALL]
+    pids_limit: 512
+    networks: [edge, data]
   worker:
+    security_opt: ["no-new-privileges:true"]
+    cap_drop: [ALL]
+    pids_limit: 512
+    networks: [edge, data]
+    tmpfs: ["/tmp"]   # Chromium scratch; consider read_only: true with logs volume
   frontend:
+    security_opt: ["no-new-privileges:true"]
+    cap_drop: [ALL]
+    cap_add: [NET_BIND_SERVICE]
+    networks: [edge]
   db:    { networks: [data], security_opt: ["no-new-privileges:true"] }
   redis: { networks: [data], security_opt: ["no-new-privileges:true"], cap_drop: [ALL] }
   clamav:{ networks: [data] }
 networks:
-  internal: { driver: bridge }
+  edge: { driver: bridge }            # caddy <-> backend, outbound internet
+  data: { driver: bridge, internal: true }   # db/redis/clamav, no egress
```
  Backend and worker need both networks (outbound SMTP/AI/B2 via `edge`, data stores via `data`). Test each change in staging (`scripts/deploy-*.test.cjs`, `docs/runbooks/production-like-staging-gates.md`) since the worker healthcheck writes to `/tmp`.
- Regression test: `scripts/check-ops-security.cjs` (assert `cap_drop`/`no-new-privileges` on backend/worker/frontend and that db/redis are not on the edge network).

#### INF-03 Low, Confirmed: secrets delivered as plain environment variables; Redis password on the command line
- Evidence: `docker-compose.prod.yml` backend/worker `environment:` (JWT, ADMIN_JWT, SECRET_ENCRYPTION_KEY, SIGNED_URL_SECRET, S3 keys, SMTP, push keys), `redis` `command: ... --requirepass ${REDIS_PASSWORD}`. Worker receives `JWT_SECRET` and S3 keys it may not need.
- Impact: visible via `docker inspect`, `/proc/<pid>/environ`, `ps` (redis), and to anything that can read the Docker socket. Low because the host is single-tenant and SSH-hardened.
- Smallest fix: Docker secrets / `*_FILE` for the highest-value values; Redis password via config file or `REDIS_PASSWORD` env read inside a wrapper; trim worker env to what `workers/` needs.

#### INF-04 Low, Confirmed: Caddy has no request-body cap, no access log, and a broad `connect-src`
- Evidence: `Caddyfile` has no `request_body`/`max_size` and no `log` directive in any site. App, wildcard and `:443` CSP all include `connect-src ... wss:` (any WebSocket host, `Caddyfile` app block header) and `style-src 'unsafe-inline'` (also in backend helmet, `index.ts:128`).
- Impact: body-size abuse relies on the backend (see APP-05); no origin-side access trail for incident response (Cloudflare logs only); `wss:` weakens the exfiltration containment the backend CSP comments describe.
- Proposed diff (REQUIRES APPROVAL): add `request_body { max_size 60MB }` inside `handle /api/*` (uploads are capped at 52 MB by `MAX_FILE_SIZE_MB`), add `log { output file /data/access.log { roll_size 50mb roll_keep 5 } format json }` with query strings dropped (`query { delete token delete sig }` filters), and replace `wss:` with `wss://app.{$APP_DOMAIN} wss://*.{$APP_DOMAIN}`.
- Regression test: `scripts/check-ops-security.cjs`.

#### INF-05 Low, Architectural risk: admin console host has no network-level restriction in the repo
- Evidence: `admin.` falls into the wildcard site (`Caddyfile` section 3, same SPA from `/srv/app`, same CSP) and `ADMIN_WEBAUTHN_ORIGIN` defaults to `https://admin.neryth.com` (`docker-compose.prod.yml` backend env). `god-dashboard/` is not part of the deploy images. Protection is purely application-level (WebAuthn/TOTP/Turnstile, `isAdminDomain`, `index.ts:403`).
- Impact: a flaw in admin auth is exposed to the whole internet. Optional hardening outside the repo: Cloudflare Access or IP allow-list for `admin.neryth.com`; in Caddy a dedicated `admin.{$APP_DOMAIN}` site with a `remote_ip`/client-cert matcher (REQUIRES APPROVAL).

#### INF-06 Low, Potential (needs verification): no restore-drill evidence in the repo; WAL archive is a host-local volume
- Evidence: `docker-compose.prod.yml` `postgres_wal_archive` volume + `archive_command` copy to local volume; `scripts/pitr-base-backup.sh` and `scripts/backup.sh:372-409` upload encrypted, signed sets to B2 with Object Lock, which is strong. The runbook requires a disposable drill with evidence (`docs/runbooks/server-switch-runbook.md:358-366`), but no drill output is committed (`reports/` only has `conductor/`). I could not tell whether WAL segments themselves are shipped offsite between base backups (RPO).
- Action for owner: produce and keep one signed `pitr-drill` evidence file; state RPO explicitly.

#### INF-07 Low, Optional: smaller infra items
- `redis:7-alpine` is the only unpinned image (`docker-compose.prod.yml` `redis`); `scripts/docker-image-base-pinning.test.cjs` does not cover it.
- `Dockerfile.frontend`: `xcaddy build --with github.com/caddy-dns/cloudflare@v0.2.4` pulls unpinned transitive Go modules and has no HEALTHCHECK (Trivy DS-0026); no `USER` (INF-02).
- Nine ops scripts `source "${PROJECT_DIR}/.env"` (`scripts/backup.sh:33`, `restore.sh:12`, `restore-offsite.sh:16`, `pitr-*.sh`, `wal-archive.sh:38`, ...) while `monitor.sh` uses the safe loader `load_env_file_without_eval`. A `$`, backtick or `$(...)` in a secret value would be executed/mangled. Use the safe loader everywhere.
- `backend/scripts/ai-eval-runner.Dockerfile` runs as root and `apk add` without `--no-cache` (non-production eval tooling).
- Positive host baseline (`scripts/bootstrap-host.sh:578-593, 607-630, 644-655`): key-only SSH, `PermitRootLogin no`, `AllowUsers`, forwarding disabled, SSH ports allow-listed by CIDR, fail2ban, unattended-upgrades, UFW default-deny, DOCKER-USER ingress allow-list so published ports cannot bypass UFW.

## 3. Verified OK (with evidence)

Injection and input handling
- SQL: every `$queryRawUnsafe` is parameterized (`utils/vectorSearch.ts:140-185`, `services/ai/ragPipeline.ts:966-1000`, `routes/adminAnalytics.ts:449-490` all pass values as `$n`; strings built only from static fragments). `Prisma.raw` inputs are constants or numeric-validated (`utils/pgvector.ts:35-50,223`, `services/mobileSyncPersistence.ts:22`, `services/protectedMediaMigrationService.ts:404` table name chosen from a two-value ternary). `SET LOCAL lock_timeout` interpolations are numeric constants. No dynamic `orderBy` from request input found.
- Mass assignment: spreads of `req.body` into services are followed by explicit field whitelists (e.g. `services/certificateService.ts:350-370`, `:270-290`); `routes/sla.ts:292`, `surveys.ts:286`, `checklists.ts:113` pass through service-layer field handling (sampled certificates; the others not traced field-by-field).
- Pagination caps in place: `middleware/validators.ts:38-49`, `routes/workOrders.ts:196`, `maintenance.ts:200`, `notifications.ts:22`, `measurements.ts:30`.
- Prototype pollution: `sanitizeDeep` drops `__proto__/constructor/prototype` keys; no `lodash.merge`/`deepmerge` in runtime paths.
- CSV formula injection neutralized server and client: `services/reporting/reportExporter.ts:410-416`, `frontend/src/pages/Reports.tsx:193-197`.
- Email templates escape every interpolated value and validate URL schemes: `templates/emailTemplates.ts:55-95,145`, `templates/feedbackNotificationEmail.ts:30-60`.
- Frontend: no `dangerouslySetInnerHTML`/`innerHTML`/markdown renderer; print popups escape all values and restrict image data URLs (`frontend/src/lib/qrPrintDocument.ts:1-40`); `target="_blank"` links carry `rel="noopener noreferrer"`.

Files and storage
- Uploads: strict extension+MIME+magic-byte allow-lists (`routes/documents.ts:97-101,151-172`, `services/manualFileValidation.ts:30-70`), 10 MiB cap, SVG active-content rejection for branding (`services/brandingAssetValidation.ts:122-133`), nosniff via helmet.
- Downloads are gated on a clean malware verdict and re-verify bytes (`routes/documents.ts:546-572, 612-638`, `routes/manuals.ts:1272-1300`: HTTP 423 until scanned); legacy `/uploads/*` is denied (`index.ts:545`, `middleware/protectedUploads.ts:35-45`).
- Signed local download: HMAC with `crypto.timingSafeEqual`, hex-format check, resolved-path-inside-base guard (`services/storageService.ts:751-780`, `:633-636`).

SSRF and outbound
- Webhook delivery: HTTPS only, DNS resolved then pinned, private/loopback/link-local/CGNAT/mapped-IPv6 blocked, peer address re-checked after connect, redirects rejected, 15 s ceiling (`utils/safeOutboundRequest.ts:55-115`, `utils/urlValidator.ts`); validated again on update (`routes/webhooks.ts:205-215`) and at send time (`services/webhookService.ts:171`). Webhook secrets encrypted at rest and shown once (`routes/webhooks.ts:153-156`).
- Other server-side fetches (Ollama, OpenAI base, Turnstile, push providers) use operator-configured URLs, not request input.

Web layer
- Helmet CSP with per-request nonce, HSTS preload, frameguard deny, nosniff (`index.ts:110-150`, `middleware/cspNonce.ts`); `x-powered-by` and ETag disabled (`index.ts:58-61`).
- CORS: exact allow-list, `null` origin refused, no reflection (`index.ts:265-326`).
- Error handler hides messages/stack outside development (`middleware/errorHandler.ts` `devMessage`); `/health` minimal, detail behind `authenticateAdmin` (`routes/index.ts:82-129`); Sentry `sendDefaultPii:false` and auth/cookie header stripping (`config/sentry.ts:40-76`); logger redacts credential keys and emails (`config/logger.ts:29-62`). Residual: query strings in logged `originalUrl` are not scrubbed, but the token-in-URL surface is limited to `/api/files/download` (short-lived signature) and `/api/auth/verify-email`.
- Open redirects: `routes/scan.ts:30-41` (UUID-validated, fixed `config.appUrl` base), `routes/auth.ts:1382-1388` (fixed `APP_URL`, `encodeURIComponent`).
- Inbound webhooks: HMAC SHA-256 + `timingSafeEqual` + timestamp window (`routes/emailDeliveryWebhook.ts:82-105`), SendGrid signed-event verification with raw-body limit (`routes/sendgridEventWebhook.ts:12,75-81`); raw-body routes mounted before generic parsers.
- Crypto: no `Math.random` for secrets (only jitter and test vectors); no MD5/SHA-1; GCM IVs random 12 bytes; token comparisons use `timingSafeEqual` (`services/mobileTokenService.ts:262`).
- `/api/internal/*` is blocked at the edge on every public site (`Caddyfile` `block_internal_api`), source maps are 404 (`Caddyfile` `spa_static_assets`), client-IP headers are rewritten from `{client_ip}` with `trusted_proxies_strict` (`Caddyfile:19-35, 122-130`), so `index.ts:68-76` trusting `CF-Connecting-IP` is safe as long as the backend is reachable only through Caddy (true: no published backend port).
- Frontend session handling: tokens not persisted (`store/authStore.ts` `partialize`), SW caches API as NetworkOnly (`frontend/vite.config.ts:72-73`), offline snapshots/drafts purged on auth-boundary events (`services/sessionBoundary.ts:20-35`), no source maps configured for production.
- AI: no tool/function calling in `services/ai`, provider data boundary masks credentials/PII (`services/ai/providerDataBoundary.ts`), output rendered as text, per-tenant AI limits exist (`middleware/aiRateLimits.ts`), RAG queries filter by company and facility (`ragPipeline.ts:966-1000`).
- Mobile (high level): iOS ATS strict, Android cleartext off with system trust anchors only (`mobile/plugins/withNerythAndroidNetworkSecurity.cjs:24-43`, debug CA only under `debug-overrides`), tokens in SecureStore with `WHEN_UNLOCKED_THIS_DEVICE_ONLY`, no `.p8/.jks/google-services` committed, `eas.json` has no secrets. No certificate pinning (Optional hardening).

Infra and CI
- Compose: DB/Redis/ClamAV not published; Redis requires password; DB owner credential not given to long-running services; images pinned by digest (except redis); `.dockerignore` strips env/backups/seed.
- Backups: GPG-encrypted to a pinned subkey, signed manifest, append-only B2 with Object Lock, local retention caps, owner-Mac pull path (`scripts/backup.sh:329-409`).
- Monitoring: monitor.sh checks backup/WAL age, TLS expiry, queue depth, ClamAV signature age, Sentry probe and independent uptime, with alert email required in production (`scripts/monitor.sh:54-62`).
- CI: actions pinned by commit SHA, `contents: read`, `persist-credentials: false`, no `pull_request_target`.

## 4. Not checked / could not run

- Trivy vulnerability scan (fs and images): DB download blocked by sandbox TLS inspection. The Node/Alpine/Chromium/Caddy layers and the built images are unscanned. Run `trivy image` on `neryth-app` and the frontend image outside the sandbox.
- Semgrep: 23 scan errors were reported and not examined; semgrep rules for Express CSRF/session were not tuned.
- Live Cloudflare configuration (WAF rules, Authenticated Origin Pulls, Access, cache rules, SSL mode), actual host UFW/iptables state, `.env` on the server, container runtime flags: repo-only review as instructed.
- Whether `seed.ts` was ever executed against production (APP-01), whether PR #27 and similar PRs target a base that runs CI, and GitHub branch-protection settings (DEP-02): needs owner/GitHub access.
- Whether a restore/PITR drill has been performed and its evidence (INF-06): not in repo.
- Authentication, session/CSRF cookie flags, tenant-isolation internals (Prisma tenant extension), DB schema: covered by other audit slices.
- Dev-dependency advisories (`npm audit` without `--omit=dev`), `npm ci` lifecycle scripts, Playwright/k6 test assets, `stress-test/`, `zapier-integration/` source beyond its audit.
- Mobile native code and deep-link handlers were reviewed only at config level (`app.json`, `eas.json`, network-security plugin); no binary analysis.
- `scripts/deploy.sh` (2956 lines) and `restore*.sh` were grepped for dangerous patterns (`curl|sh`, `eval`, `--privileged`, docker.sock) but not read end to end.
- Landing static pages' client-side JS was not reviewed beyond CSP (`script-src 'self'`, `form-action 'none'`).
