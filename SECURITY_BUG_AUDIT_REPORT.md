# Neryth — Security & Bug Codebase Audit Report

**Workflow:** `security-bug-codebase-check` (multi-agent, research-calibrated)
**Date:** 2026-06-29 · **Branch:** `v7.5-design` · **Commit:** `b761f90`
**Run ID:** `wf_361ffe20-20b`

---

## Türkçe Yönetici Özeti (Kaan için)

Otomatik çok-ajanlı bir güvenlik + bug denetimi çalıştırdık. Workflow şunları yaptı: saldırı yüzeyini haritaladı (6 alan), GitHub açık kaynak en iyi pratiklerini araştırdı (OWASP Web/API/LLM, semgrep/CodeQL kural setleri, multi-tenant SaaS izolasyon checklist'leri → 93 maddelik checklist), 12 boyutta paralel bulgu avı yaptı (102 ham bulgu), ve her bulguyu "aksi kanıtlanana kadar yanlış" mantığıyla şüpheci bir doğrulayıcıya doğrulattı.

**Sonuç: Evet, gerçek güvenlik açıkları var.** En önemlisi: **tesis (facility) izolasyonu birçok endpoint'te eksik.** Bir kullanıcı, atanmadığı bir tesisin iş emirlerini, belgelerini, RAG/AI sohbet bağlamını ve istatistiklerini sadece UUID tahmin/numaralandırarak okuyabiliyor. CLAUDE.md bunu açıkça "ship-blocker" (sevk-engelleyici) olarak işaretliyor.

**Doğrulanmış 21 bulgu:** 2 ship-blocker, 7 yüksek, 10 orta, 2 düşük (dedup sonrası ~19 benzersiz konu).

> ⚠️ **Not — eksik kapsam:** Çalışma sırasında Anthropic tarafında geçici "service busy" (rate-limit) yaşandı; bazı doğrulama ajanları ve final sentez ajanı başarısız oldu. Yani **102 ham bulgunun bir kısmı, gerçekten yanlış oldukları için değil, rate-limit yüzünden doğrulanamadan elendi.** Aşağıdaki 21 bulgu, doğrulamadan **geçmiş** yüksek-güvenli alt kümedir (taban değer, tavan değil). Servis rahatladığında `/security-bug-codebase-check` skill'i tekrar koşturarak kalanları da doğrulayabiliriz.

---

## 0. Remediation status (updated 2026-06-29)

**Fixed & verified this session — 13 findings (`tsc` clean, 1977/1977 backend tests green):**

| ID | Fix | File(s) |
|----|-----|---------|
| SB1 | RAG `/chat` + `/chat/stream` now verify `facilityId` via `assertFacilityAccess` | `routes/ai.ts` |
| SB2 | Manuals list scopes non-admins to assigned facilities (+ org-wide) | `routes/manuals.ts` |
| H1 | Work order `GET /:id` enforces facility access (TECH may see own WO) | `routes/workOrders.ts` |
| H2 | Document view/download resolve facility (direct→system→part→record→WO) and check access | `routes/documents.ts` |
| H3 | Report generate + saved-report view + export verify `filters.facilityId` | `routes/reports.ts` |
| H4/M1 | Manuals upload: in-handler facility check + orphaned-file cleanup | `routes/manuals.ts` |
| M2 | Manuals `PUT /:id` checks existing facility; only admins transfer | `routes/manuals.ts` |
| M3 | WO stats scoped to assigned facilities (service now accepts `string[]`) | `routes/workOrders.ts`, `services/workOrderService.ts` |
| M4 | Certificate stats scoped to assigned facilities | `routes/certificates.ts`, `services/certificateService.ts` |
| M7 | Webhook body coerced to strings (blocks Prisma operator injection) | `routes/integrations.ts` |
| M8/M9 | External-API WO number uses collision-resistant generator | `routes/externalApi.ts` |
| L1 | Manuals download passes error callback + `headersSent` guard | `routes/manuals.ts` |
| — | New shared guard `assertFacilityAccess` / `getAssignedFacilityIds` | `middleware/facilityAccess.ts` (new) |

**Also fixed & verified (2nd pass — backward-compatible, `tsc` clean, full suite green + new encryption unit tests):**

| ID | Fix | File(s) |
|----|-----|---------|
| M5/H6 | External-API auth unified onto canonical `authenticateApiKey` (12-char prefix, bcrypt, **plan gate**, per-key-ID rate limit). Legacy `X-Api-Key` header still accepted (mapped to `Bearer`). `write:work-orders` permission required on WO create | `routes/externalApi.ts` |
| H5 | Incoming webhook: IP rate-limit + verified-signature **replay dedup** (Redis, in-memory fallback) + optional signed-timestamp freshness — no integrator change needed | `routes/integrations.ts` |
| M6 | Webhook/integration secrets **encrypted at rest** (AES-256-GCM); decrypt-with-fallback keeps existing plaintext rows working; one-time migration script provided | `utils/encryption.ts` (new), `routes/integrations.ts`, `routes/webhooks.ts`, `services/webhookService.ts`, `scripts/encrypt-existing-secrets.ts` (new) |
| M-lint | `npm install` restored eslint toolchain — lint now runs (0 errors, 162 pre-existing warnings) | `backend/` |
| H7-partial | `npm audit fix` (non-breaking): **undici (TLS bypass) + ws (DoS)** and others fixed (22→11 vulns) | `backend/package-lock.json` |

**Operational notes for M6:** set env **`SECRET_ENCRYPTION_KEY`** (32-byte hex or any passphrase) in production to activate encryption (without it, secrets stay plaintext + a warning is logged — graceful, non-breaking). Then run `SECRET_ENCRYPTION_KEY=… npx ts-node scripts/encrypt-existing-secrets.ts` once to encrypt pre-existing rows.

**Still open (low risk):**
- **nodemailer high** — the only remaining runtime-dep high. Its fix is a **breaking** v8→v9 bump, and the vulnerable paths (`raw` message option, `List-*` header injection, `jsonTransport`) are **not used** by Neryth's `sendMail` wrapper → practical risk ~nil. Recommend a separate, tested v9 upgrade rather than a blind `--force`.
- **L2** — god-dashboard audit writes use fire-and-forget `setImmediate` (low; forensic-durability nicety).

---

## 1. Methodology

| Phase | What ran |
|-------|----------|
| **Recon** | 6 mappers (routes, middleware, core services, AI/RAG, frontend, config/schema) + tooling runner (`npm audit`, `tsc`, `eslint`, `verify:security`) |
| **Research** | 5 analysts: OWASP Web/API Top 10, OWASP LLM/RAG Top 10, multi-tenant SaaS isolation, Express/Prisma/JWT CVEs, OSS rule corpora (semgrep-rules, CodeQL, njsscan, eslint-plugin-security, gitleaks) → **93 calibrated checks** |
| **Audit** | 12 finder dimensions (10 security + 2 bug families), each reading real code → **102 raw findings** |
| **Verify** | Adversarial refute-by-default verification per finding; ship-blocker/critical/high got 2 voters → **21 confirmed** |
| **Synthesize** | Rate-limited (failed in-flight) → synthesis done by hand below |

This workflow *combined the project's own specialist agents* (`neryth-cybersec`, `Explore`) *with external OSS best-practice research* — the "AI automation expert" brief.

---

## 2. Tooling signals (concrete, no verification needed)

### `npm audit`
- **Backend (prod deps): 22 vulns — 0 critical, 6 high, 16 moderate.** Runtime-relevant highs (fix prioritized):
  - **`undici`** — TLS cert-validation bypass (SOCKS5 ProxyAgent) + header injection via `Set-Cookie`. *Fix available, non-breaking.*
  - **`nodemailer`** — CRLF header injection in `List-*` headers + `jsonTransport` file/url-access bypass. **Used for password-reset & notification mail.** *Fix available, non-breaking.* → also Finding **H7** below.
  - **`langsmith`** — SSRF via tracing header injection + prototype pollution. *Fix is a breaking major bump.*
  - **`ws`** (+ engine.io, socket.io-adapter) — memory-exhaustion DoS. *Fix available, non-breaking.*
- **Frontend: 13 vulns — 3 critical, 5 high.** **All criticals/highs are dev/test-only toolchain** (`vitest`, `happy-dom`, `vite`, `form-data`) — not shipped runtime, but worth patching for a safe dev environment.

### Static checks
- **`tsc --noEmit` backend: CLEAN (0 errors).**
- **`tsc --noEmit` frontend: CLEAN (0 errors).**
- **`eslint` backend: COULD NOT RUN** — `eslint`, `typescript-eslint`, `@eslint/js` are in `devDependencies` but **not installed** in `node_modules`. Run `npm install` in `backend/` to restore the lint toolchain (Finding **M-lint**).
- **`verify:security` (scripts/security-verification.ts): INCONCLUSIVE** — it is an HTTP probe against `http://localhost:3001`, which was not running. The 36 "failures" are connection-refused artifacts (`status:0`), **not real regressions**. Re-run with the backend up (or `TARGET` env) to certify live posture.

---

## 3. Confirmed findings (ranked, deduplicated)

> **The dominant theme (8 findings):** facility-level isolation is enforced on *list* endpoints but **missing on single-record GETs, downloads, stats endpoints, RAG chat, and report generation.** The systemic fix is a shared `assertFacilityAccess(user, facilityId, db)` helper applied to every handler that accepts a client-supplied id/facilityId. See §4.

### 🔴 Ship-blockers

**SB1 — RAG `/api/ai/chat` trusts client `facilityId` → cross-facility document disclosure**
`backend/src/routes/ai.ts:48-73` (→ `chatService.chat` → `ragPipeline.retrieveContext` → `searchVectors`)
Client-supplied `facilityId` from `req.body` flows unchecked into the pgvector similarity search. A VIEWER in facility A sends `facilityId=<facility-B-uuid>` and receives embedded document chunks (manuals, maintenance records) from facility B. No `FacilityAssignment` check.
**Fix:** verify the user is assigned to `facilityId` (or is ADMIN/SUPER_ADMIN) before `chat()`; if omitted, scope retrieval to the user's assigned facilities (`"facilityId" = ANY($n)`).

**SB2 — `GET /api/manuals` returns ALL company documents when `facilityId` omitted**
`backend/src/routes/manuals.ts:56-88` (+ `checkFacilityAccess` in `auth.ts:400-402`)
`checkFacilityAccess` calls `next()` when no `facilityId` is passed, and the query only filters facility when the client provides it. A REQUESTER/VIEWER with **no** facility assignment calls `GET /api/manuals` with no params and gets every document across every facility, then downloads the files.
**Fix:** for non-admins with no `facilityId`, restrict to assigned facilities (`where.facilityId = { in: assignedFacilityIds }`); empty → `[]`.

### 🟠 High

**H1 — `GET /api/work-orders/:id` has no facility check** — `workOrders.ts:217-267`. Single-record fetch only filters `deletedAt:null`. Any VIEWER/REQUESTER reads any work order (description, assignee email, checklist, docs, stock movements) tenant-wide by UUID. List route's TECHNICIAN scoping gives false security.

**H2 — `GET /api/documents/:id` & `/:id/download` no facility check** — `documents.ts:108-153`. Maintenance-record documents (photos, inspection reports) for all facilities downloadable by any authenticated user via UUID. (DELETE checks `uploadedById`; view/download do not.)

**H3 — `POST /api/reports/generate` doesn't verify MANAGER's `facilityId`** — `reports.ts:39-81`. MANAGER (non-admin) supplies any facility UUID and gets full WO/cost/SLA/equipment-health reports for facilities they're not assigned to. Also affects `GET /:id/export/:format`.

**H4 — `POST /api/manuals` upload: file written to disk before authorization (TOCTOU)** — `manuals.ts:119`. Middleware order is `upload.single('file')` *before* `checkFacilityAccess`. Rejected uploads leave orphaned files on disk (disk-exhaustion DoS) and partial processing. **Fix:** reorder to `authenticate, checkFacilityAccess, upload.single('file')` + unlink on early return (or use `memoryStorage`). *(M1 is the same root cause.)*

**H5 — Incoming webhook `/integrations/webhook/receive` has no replay protection** — `integrations.ts:239-375`. HMAC verified correctly (`timingSafeEqual`), but no timestamp/nonce/delivery-id dedup and no rate limit. A captured valid request can be replayed indefinitely to flood a facility with duplicate work orders. **Fix:** require a signed timestamp (reject >5 min skew), a nonce deduped in Redis (TTL 10 min), and add `express-rate-limit`.

**H6 — `externalApi.ts` rate limiter keys on 8-char prefix, not key ID** — `externalApi.ts:77-81`. Bucket key = `apiKey.substring(0,8)`; the `gemi_` prefix format is public, so prefix-collision keys share a victim's bucket (DoS) and the limiter runs *before* bcrypt auth. **Fix:** rate-limit after auth using the full key ID + the per-key `rateLimit` field (as `apiKeyAuth.ts` already does). *(Related to M4.)*

**H7 — `nodemailer` CRLF header injection (runtime dep)** — `backend/package.json`. See §2. **Fix:** `npm update nodemailer` (non-breaking).

### 🟡 Medium

**M1 — manuals upload write-before-auth** — `manuals.ts:119`. *Duplicate root cause of H4; fixed together.*

**M2 — `PUT /api/manuals/:id` doesn't check the document's *existing* facility** — `manuals.ts:195-223`. A user assigned to facility B can `PUT` a facility-A document's `facilityId` to B, reassigning/stealing ownership. **Fix:** check access to `existing.facilityId` first; only ADMIN may transfer between facilities.

**M3 — `GET /api/work-orders/stats/summary` no facility restriction** — `workOrders.ts:613-627`. Any authenticated user gets a facility's WO backlog/tempo stats by UUID.

**M4 — `GET /api/certificates/stats/summary` no facility restriction** — `certificates.ts:103-120`. Same pattern; leaks certificate expiry/status stats cross-facility.

**M5 — `externalApi.ts` uses bespoke `X-Api-Key` auth, diverging from `apiKeyAuth.ts` (`Bearer`, 12-char prefix, plan gate)** — `externalApi.ts:27-66`. The external path skips the `canUseFeature(companyId,'apiAccess')` plan gate (plan-gate bypass) and uses an 8-char prefix that mismatches the 12-char storage prefix. **Fix:** use the shared `authenticateApiKey` middleware.

**M6 — Webhook/integration HMAC secret stored in plaintext** — `integrations.ts:68` (`secretHash: secret // plaintext`). DB compromise exposes all HMAC secrets → forge valid webhook signatures. **Fix:** encrypt at rest (AES-256-GCM, key from env), decrypt on read for HMAC.

**M7 — Prisma operator injection on webhook body** — `integrations.ts:257-266`. `facilityId`/`externalSystemId` from `req.body` go into a Prisma `where` without primitive coercion; `{not:null}` widens the query (info-oracle). **Fix:** assert `typeof === 'string'` (or Zod-parse) before querying.

**M8 — `externalApi.generateWONumber` uses `COUNT(*)+1` → duplicate WO numbers under concurrency** — `externalApi.ts:89-93,132`. Read-then-write race; the service-level `generateWorkOrderNumber` was already hardened with `crypto.randomBytes(3)` but this route reimplements the old scheme. **Fix:** import & reuse `generateWorkOrderNumber`. *(M9 is the same root cause.)*

**M9 — duplicate of M8.**

**M-lint — backend lint toolchain not installed** — `npm run lint` fails; `eslint`/`typescript-eslint`/`@eslint/js` missing from `node_modules`. **Fix:** `npm install` in `backend/`, then wire lint into CI.

### 🟢 Low

**L1 — `manuals.ts` download: `res.download` without error callback** — `manuals.ts:280`. Mid-stream file errors after headers are flushed are silent (no log) and can trigger a secondary `ERR_HTTP_HEADERS_SENT`. **Fix:** pass the completion callback; guard the outer catch with `!res.headersSent`.

**L2 — god-dashboard audit writes are fire-and-forget `setImmediate`** — `godDashboard.ts` (100-108, 183-191, 302-311, …). Sensitive platform-admin actions can complete with no persisted audit record (lost on shutdown or transient DB error; degraded to `logger.warn`). **Fix:** `await` the audit insert before responding (or durable queue) and escalate failures to `logger.error`.

---

## 4. Systemic recommendation — one helper, many fixes

Most isolation findings (SB1, SB2, H1, H2, H3, M2, M3, M4) share one root cause: **single-record / stats / RAG handlers accept a client id without an authorization check.** Instead of 8 scattered patches, add one reusable guard and apply it everywhere:

```ts
// backend/src/middleware/facilityAccess.ts (new)
export async function assertFacilityAccess(
  user: { id: string; companyId: string; role: UserRole },
  facilityId: string | null | undefined,
  db: PrismaClient,
): Promise<boolean> {
  if (user.role === 'ADMIN' || user.role === 'SUPER_ADMIN') return true;
  if (!facilityId) return false;                       // non-admin must specify
  const a = await db.facilityAssignment.findUnique({
    where: { userId_facilityId: { userId: user.id, facilityId } },
    select: { id: true },
  });
  return !!a;
}
```

Apply at the top of every handler that reads/mutates by id or accepts `facilityId`. For list/stats with no `facilityId`, fall back to the user's `assignedFacilityIds` IN-list.

---

## 5. Coverage gaps & caveats

- **Rate-limit truncation:** ~80 raw findings were dropped from the confirmed set because their verification agents were rate-limited (not because they were false). Re-run `/security-bug-codebase-check` when the service is free to recover them.
- **`verify:security` needs a live backend** on `:3001` to be meaningful.
- **`eslint` needs `npm install`** in `backend/` to produce a real lint result.
- **Dynamic/auth runtime testing** (actual 403 enforcement, token rotation) was not exercised — these are static-code findings. The fixes should be confirmed with an integration test per endpoint.

---

## 5b. Run-2 audit (re-run against the run-1-fixed tree) — 30 confirmed, 28 fixed

A second full run (synthesis succeeded this time) confirmed the run-1 fixes held AND surfaced a **new, distinct** set of issues the rate-limited first run never verified. Commits `ad25523` + `efbc245`. All fixed items: `tsc` clean, 1982 backend tests green.

**Ship-blockers (new):**
- Work order **LIST** scoped only TECHNICIAN — VIEWER/REQUESTER saw every facility's work orders. (run-1 fixed only `GET /:id`.) → scoped VIEWER/REQUESTER.
- Maintenance record `GET /:id` had no facility check → added (record→part→system→facility).

**High (new) — all fixed:** System & Part `GET /:id` facility checks; Document upload + DELETE facility checks; **WO status/complete/checklist mutation routes had NO role guard** (VIEWER/REQUESTER could mutate) → `requireRole('TECHNICIAN')`; External-API GET routes missing `requireApiPermission` → added; PUT `/webhooks/:id` missing SSRF revalidation → added `validatePublicUrl`; `timingSafeEqual` 500-DoS on non-64-hex signature → format pre-check; QR ZIP stream missing archiver error listener (process crash) → added; PUT `/api-keys/:id` rateLimit cap + empty-permission lockout → fixed.

**Medium (new) — fixed:** facility features, survey stats/upcoming facility checks; GET facility integrations now ADMIN-only; WO list hides `assignedTo` from REQUESTER (RBAC #1); QR `/scan` requires UUID entityId.

**Deferred (low, documented):**
- **#27** `PATCH /work-orders/:id/waiting-reason` only allows assignee/ADMIN — secure as-is; a MANAGER convenience gap, not a hole.
- **#28** 5× `$queryRawUnsafe` in `ai/vectorSearch.ts` / `ragPipeline.ts` — inputs are computed embedding vectors (not user free-text), so injection risk is low; migrating to the `$queryRaw` tagged-template API is a hardening follow-up.

**Caveat:** run-2 also hit Anthropic rate-limits on many verify agents — 30 of 99 raw findings were adversarially verified. A further re-run when the service is idle may surface more.

---

## 5c. Run-3 audit (re-run against the run-2-fixed tree) — 17 confirmed, 7 fixed

Third pass (synthesis succeeded) confirmed run-1/run-2 fixes held and surfaced the **maintenance.ts parallel** of the run-2 work-order RBAC holes, plus auth-hardening items. Commit `3cc5154`. `tsc` clean; 1982 tests green.

**Fixed (critical/high):**
- **`maintenance.ts` RBAC** — POST (create), PUT (update), DELETE, PATCH `/:id/review` had **no role guard** (VIEWER/REQUESTER could create/edit/delete/review maintenance records) → `requireRole('TECHNICIAN')`. **Maintenance LIST** now scopes VIEWER/REQUESTER to assigned facilities.
- **`POST /ai/embed-document`** now verifies the document's facility (a MANAGER could re-embed another facility's document).
- **Auth brute-force** — rate limiters added for admin TOTP 2FA, verify-email, set-password (`index.ts`).

**Deferred (need frontend coordination or larger change):**
- Admin login lacks **Turnstile** bot check (#14) — needs a frontend token; user-login already has it.
- Access/refresh **tokens returned in JSON body** (#3/#11) — SPA uses the Bearer path; moving to httpOnly-cookie-only is a frontend-coupled change.
- **Token revocation list is process-local** (#13) — move to Redis (TTL = token expiry) for multi-instance logout.
- **bcrypt cost 10→12** for admin (#16); **langsmith** high needs a breaking `@langchain` major.
- AI defense-in-depth (#7 global rate-limiter singleton — route limiters are the primary control; #8 prompt-injection regex; #9 RAG document hash/integrity) and #15 (= #27) and #17 (`resolveCreateRole` SUPER_ADMIN handling).

> Across 3 runs the audit confirmed ~64 findings and **fixed ~42** (the rest deferred above or documented as low/defense-in-depth). Each run was rate-limited, verifying only ~17–30 of ~100 raw findings — the deferred-by-rate-limit tail is shrinking but not empty.

---

## 6. Reusable workflow

This audit is now a permanent, re-runnable skill: **`/security-bug-codebase-check`** (saved at `.claude/workflows/security-bug-codebase-check.js`). Modes: `full` (default), `security`, `bugs`. Run it before any release or after a big merge.
