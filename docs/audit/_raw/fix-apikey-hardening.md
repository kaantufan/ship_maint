# Fix report: API-key and application hardening (AUTHN-03/TEN-09, TEN-11/APP-07, APP-04, APP-05, APP-06, APP-03, APP-11, APP-10)

Branch `audit/full-system-audit-20261114`, working tree only (no git write operations were run).
All test commands: `cd backend; U=postgresql://test:test@127.0.0.1:55432/neryth_fix2; DATABASE_URL=$U DIRECT_URL=$U JWT_SECRET=ci-test-secret-key-not-for-production NODE_ENV=test npx vitest run <files>` (sandbox disabled).

## Summary

| Finding | Status |
|---|---|
| AUTHN-03 / TEN-09 API key hash | FIXED & VERIFIED |
| TEN-11 / APP-07 QR `Cache-Control: public` | FIXED & VERIFIED |
| APP-04 Socket.IO origin `*` + `query.token` | FIXED & VERIFIED |
| APP-05 10 MB pre-auth JSON limit | FIXED & VERIFIED (see note on the pre-fix evidence) |
| APP-06 AES-GCM tag/IV pinning | FIXED & VERIFIED |
| APP-03 `documentUrl` scheme (backend half) | FIXED & VERIFIED (certificates, renew, compliance); surveys: nothing to fix |
| APP-11 non-recursive path-traversal filter | FIXED & VERIFIED |
| APP-10 scheme-blind CORS origin matching | IMPLEMENTED, AWAITING VERIFICATION (source-level test only; negative cache NOT done) |

## AUTHN-03 / TEN-09 - bcrypt 72-byte truncation of API keys

- Root cause: `bcrypt.hash/compare` over `gemi_<48 chars>_<64 hex>` only sees the first 72 bytes, so 18 of 64 secret hex chars were verified.
- Change:
  - New `backend/src/utils/apiKeyHash.ts`: `hashApiKey(rawKey)` = lowercase hex `sha256(rawKey)`; `verifyApiKeyHash(rawKey, storedHash)` selects the branch by stored format. A hash starting with `$2` goes to the legacy `bcrypt.compare`. Anything else is compared with `crypto.timingSafeEqual` (length checked first).
  - `routes/apiKeys.ts`: POST create and POST `/:id/rotate` store `hashApiKey(rawKey)` instead of `bcrypt.hash(rawKey, 12)`. The `bcryptjs` import is removed.
  - `middleware/apiKeyAuth.ts`: verification calls `verifyApiKeyHash`. Header comment updated.
  - `services/apiKeyScope.ts`: one comment only ("per-tenant bcrypt record" -> "stored key hash").
  - Why a new util file instead of `apiKeyScope.ts` or `apiKeyAuth.ts`: `middleware/remaining.test.ts` mocks `../services/apiKeyScope` with three functions and `__tests__/routes/advancedRoutes.test.ts` mocks `../../middleware/apiKeyAuth` with only `API_PERMISSIONS`. Any new export in either module would be `undefined` in those (non-owned) tests. I confirmed this: my first attempt (helper in `apiKeyAuth.ts`) turned "advancedRoutes > creates a new API key" red; moving it to a module nobody mocks fixed it.
- Tests:
  - New `backend/src/middleware/apiKeyAuth.test.ts` (5 tests): new-format key authenticates; new-format key differing only after byte 72 is rejected (401 `API_KEY_INVALID`); end-to-end through the real POST handler (the stored hash must be a 64-char hex sha256 and a key whose last hex char is changed must be rejected); legacy bcrypt-hashed key still authenticates; wrong key against a legacy hash is rejected.
  - `routes/apiKeys.test.ts` updated: create and rotate assert `keyHash === sha256hex(returned key)` (the old `bcryptjs` mock is removed).
- Failing-before evidence (run on the unfixed code): `authenticates a new-format (sha256) key` failed (`expected "vi.fn()" to be called at least once`) and `a key created through POST /api-keys is rejected when it differs only after byte 72` failed (`expected 200 to be 401`). That is the audit finding reproduced end to end: a key with a different tail authenticated against the hash that POST produced. The standalone "tail rejected" test passed on old code for the wrong reason (a bcrypt compare against a sha256 string is false), which is why the end-to-end test was added.
- After: `apiKeyAuth.test.ts` 5/5, `apiKeys.test.ts` 4/4, `externalApi.test.ts` 7/7, `apiKeyScope.test.ts` 4/4, `remaining.test.ts` 66/66, `advancedRoutes.test.ts` 101/101, `uncovered-routes.test.ts` pass.
- Legacy keys stay weak until rotated. Existing rows keep the 72-byte-truncating bcrypt hash and still authenticate through the legacy branch. An operator finds them with `SELECT id, "companyId", name, "lastUsedAt" FROM api_keys WHERE "isActive" AND "keyHash" LIKE '$2%';` (new rows are 64 hex chars). `POST /api/api-keys/:id/rotate` converts a key to the new format. Legacy keys that predate facility scope (empty `facilityIds`) cannot be rotated until an admin assigns permissions and facilities (existing 409 `API_KEY_SCOPE_MIGRATION_REQUIRED`).
- Compatibility: no client change. Raw key format is unchanged; only the stored hash changes.
- `prisma/schema.prisma` still says "bcrypt hash of actual key" on `ApiKey.keyHash`. It is a comment, and I may not edit that file (see the last section).

## TEN-11 / APP-07 - QR images `Cache-Control: public`

- Root cause: both authenticated image routes set `public, max-age=86400`.
- Change: `routes/qrCodes.ts` (PNG and SVG) now send `private, no-store`. I chose `no-store` over `private, max-age=86400` because the code documents no reason for caching, the response is tenant-scoped, and the global `/api` policy is `no-store`. Cost: browsers refetch the QR image.
- Test: `routes/qrCodes.test.ts` `never lets a shared cache store the authenticated QR ... response` (PNG and SVG). Before, it failed with `"Cache-Control": "public, max-age=86400"`. After: 7/7.

## APP-04 - Socket.IO origin `*`, misleading comment, `query.token`

- Root cause: `cors.origin: '*'` with a false comment, and a `handshake.query.token` fallback.
- Change:
  - `socket/socketServer.ts`: `initSocketServer(httpServer, originPolicy)` (second parameter is required, fail-closed) with an exported `SocketOriginPolicy` type. `cors.origin` is that policy, and an `allowRequest` hook applies the same policy to the `Origin` header on every transport, because CORS headers alone do not stop a WebSocket upgrade. Requests without an Origin header (the mobile app) are allowed exactly as the HTTP policy allows them. The `query.token` fallback is removed.
  - `index.ts`: passes `corsOptions.origin` (the HTTP CORS allow-list function) to `initSocketServer`. This is the same function, not a second policy.
  - `query.token` removal: grep of `frontend/src`, `mobile/src`, `god-dashboard`, `scripts`, `stress-test`, `tests` shows the web client uses `auth: { token }` (`frontend/src/hooks/useSocket.ts`) and mobile uses the `/mobile` namespace with `auth: { accessToken }`. Nothing used the query token, so it was removed.
- Tests (`socket/socketServer.test.ts`): `cors.origin` is the shared policy and not `*`; `allowRequest` allows an allowed origin and a missing Origin and rejects a foreign origin; a handshake with only `query.token` is rejected with `No token provided`. Before: all 5 new tests failed (`expected '*' to be [Function Mock]`, etc.). After: 24/24 (`src/socket`: 65/65).
- Compatibility: the browser origins that already pass HTTP CORS are unaffected. A native client that sends an `Origin` header outside the allow-list would now be refused. The mobile app does not send one (it already works against the HTTP CORS layer). `scripts/check-ops-security.cjs` (`path: '/ws'` contract) still passes. A foreign origin that is not in the allow-list but matches a verified custom domain costs the existing DB lookup twice (once for the CORS headers, once for `allowRequest`).

## APP-05 - 10 MB JSON parsed before authentication

- Root cause: `express.json({ limit: '10mb' })` while `validatePayloadStructure` rejects anything over 500,000 characters. I grepped for routes needing more: there is none. No other `express.json` is mounted, the webhook routers use their own 64/256 kb parsers, uploads are multipart, and mobile has its own parser that runs first. The 500k character cap already bound every JSON route.
- Finding within the finding: a body-parser overflow (`entity.too.large`) fell through to the generic error handler as `500 INTERNAL_ERROR` with a Sentry capture. Lowering the limit would have made that reachable for bodies of 600 KB to 10 MB, so it is translated to a proper 413.
- Change:
  - `middleware/sanitize.ts`: exports `JSON_BODY_LIMIT = '600kb'` and `rejectOversizedJsonBody` (error middleware: `entity.too.large` -> 413 `{ success: false, error: { code: 'PAYLOAD_TOO_LARGE', message } }`, everything else `next(err)`). The existing 500k-character 413 in `validatePayloadStructure` now uses the same standard body (it used to send a legacy string `error`, because the normaliser is mounted after it).
  - `index.ts`: `app.use(express.json({ limit: JSON_BODY_LIMIT })); app.use(rejectOversizedJsonBody);` and a direct import from `./middleware/sanitize`.
- Tests: `middleware/sanitize.test.ts` runs a real express app over loopback (700 kB body -> 413 with the contract; 550 kB -> 200; a malformed JSON error is passed on) plus the structural-cap contract. `src/index.bodyLimit.test.ts` is a source-wiring test (no `10mb`, translator directly after the parser).
- Pre-fix evidence: `src/index.bodyLimit.test.ts` failed on the old code (it still had `limit: '10mb'`), and `sanitize.test.ts` failed because `JSON_BODY_LIMIT` and `rejectOversizedJsonBody` did not exist and the structural 413 had the legacy body. The 413 behaviour tests could not fail "for a behavioural reason" because the translator is new code. After: sanitize 38/38, bodyLimit 2/2.
- Compatibility: JSON bodies over about 600 KB now get 413 (before: 413 only above 500,000 characters, so only multi-byte-heavy text between 500k characters and 600 KB changes). Mobile (`/api/v1/mobile`) is untouched.
- Test outside my files that now fails: `routes/emailDeliveryWebhook.test.ts:257` hard-codes the old source string. See the last section.

## APP-06 - AES-GCM decrypt does not pin tag/IV length

- Change: `utils/encryption.ts`: constants `IV_BYTES = 12`, `AUTH_TAG_BYTES = 16`; `createCipheriv` and `createDecipheriv` get `{ authTagLength: 16 }`; `decryptSecret` throws `Invalid encrypted secret format` unless the value has 5 `:` parts, a 12-byte IV and a 16-byte tag. The format is unchanged, so existing ciphertexts (always 12/16) still decrypt.
- Tests (`utils/encryption.test.ts`): truncated tag (first 4 bytes of the real tag) rejected; oversized tag, 8-byte IV and a 2-part string rejected; a ciphertext built independently with `createCipheriv('aes-256-gcm', key, 12-byte iv)` still decrypts. Before: both rejection tests failed (the 4-byte tag decrypted successfully). After: 8/8. Consumers `webhooks`, `integrations`, `webhookService`, `adminTotpService` tests pass.
- Not fixed (not my file): `services/mobileAttachmentService.ts:228-232` has the same unpinned pattern (audit says DB-stored value). Needs the same two-line change.

## APP-03 - `documentUrl` scheme (backend half)

- Root cause: validators accept any string up to 1000 (certificates) / 500 (compliance) characters.
- Change: `middleware/validators.ts` adds exported `validateDocumentUrl(maxLength)`: optional (null and undefined skipped), must be a string, trimmed, length-capped, and must be `''` (clears the field) or match `^https?://` and parse with `URL.canParse`. Used in `validateCertificateCreate`, `validateCertificateUpdate` (both replace the old length-only rules), `POST /certificates/:id/renew` (found during verification: it spreads `req.body` into the service and previously had no `documentUrl` validation at all) and `PUT /compliance/checks/:id`.
- Surveys: nothing to change. `Survey.documentUrl` exists in the schema, but no API path writes it (`surveyService.createSurvey`/`updateSurvey` build their data from an explicit field list that does not include it), so `routes/surveys.ts` is untouched.
- Tests: new `routes/documentUrl.validation.test.ts` (72 tests) runs the real validator chains registered on certificate create/update/renew and compliance check update. It rejects `javascript:`, mixed-case, leading-space and tab-split variants, `data:`, `vbscript:`, `file:`, `ftp:`, `//host`, `uploads/x.pdf`, `https://` and non-strings and over-length values; it accepts https/http URLs, padded URLs, `''`, `null` and absent. Before: 47 of the rejection tests failed. After: 72/72; `certificates.test.ts`, `compliance.facility.test.ts`, `validators.test.ts`, `surveys.findings.test.ts` pass (131 tests across those 5 files).
- Existing stored values are NOT migrated or re-validated. A previously stored scheme-less or `javascript:` value stays in the database and is still rendered until a user edits it. A one-off cleanup query is `SELECT id FROM certificates WHERE "documentUrl" IS NOT NULL AND "documentUrl" !~* '^https?://'` (the same for `compliance_checks`/`surveys`).
- COMPATIBILITY RISK: `frontend/src/pages/CertificateCreate.tsx:193` writes `documentUrl = uploads/<file.name>` (a relative pseudo-path; the file itself is never uploaded). Per the task (http/https only) the backend now answers 400 `documentUrl must be an http or https URL` to that. The frontend agent must stop sending that value (or send a real https link), otherwise certificate create/update with an attached file fails.
- Also: a stored `PUT` that sends `documentUrl: null` to compliance is now accepted (before it was a 400); the column is nullable.

## APP-11 - non-recursive path-traversal filter

- Root cause: a single `replace(/(\.\.[/\\])+/g, '')`, so `....//` collapses to `../`.
- Change: `middleware/sanitize.ts` `removePathTraversal` is a single linear pass with an output stack that drops each `..` plus separator as soon as it forms. A "loop until stable" regex would be quadratic on nested input such as `..` x80000 + `/` x80000 inside the 500 kB pre-auth body, which is the DoS class this file already guards against. It strips the same set (`..` followed by `/` or `\`) and nothing more; `PATH_TRAVERSAL_PATTERN` is removed.
- Tests: `....//etc/passwd` -> `etc/passwd`, `....//....//etc`, `..././etc`, `....\\windows`, plus ordinary cases; non-traversal strings (`v1.2..3`, `file...name`, `trailing..`, `dir/..`, `C:\temp\x`) unchanged; 80,000-deep nesting resolves to `''` in under 1.5 s. Before: 5 of the new tests failed. After: 38/38.

## APP-10 - CORS origin matching (IMPLEMENTED, AWAITING VERIFICATION)

- Change (pure tightening, `index.ts` only): the `https://*.domain` wildcard now also requires the origin to start with `https://`; the verified-custom-domain DB lookup runs only for `https:` origins. The 60 s negative-lookup cache from the audit is NOT done (new state, not a tightening).
- Test: two source assertions in `src/index.bodyLimit.test.ts`. There is no behavioural test, because the origin function lives inside `index.ts` and is not exported. That is why this is not marked VERIFIED.
- Compatibility: a custom domain that is only reachable over plain http (for example a local rehearsal fixture) will no longer pass CORS. Production custom domains are https, and the production allow-list is exact origins.

## Commands and results

- Targeted: `apiKeyAuth.test.ts`, `apiKeys.test.ts`, `externalApi.test.ts`, `apiKeyScope.test.ts`, `qrCodes.test.ts`, `socket/socketServer.test.ts`, `sanitize.test.ts`, `index.bodyLimit.test.ts`, `encryption.test.ts`, `documentUrl.validation.test.ts`, `remaining.test.ts`, `advancedRoutes.test.ts`: 12 files, 338 tests, all passed.
- Wide run (`src/middleware src/socket src/index* ... certificates compliance surveys emailDeliveryWebhook errorReport advancedRoutes uncovered-routes mobile-ingress-chain webhooks integrations webhookService adminTotpService ...`): 52 files, 1063 tests, 1061 passed, 2 failed:
  1. `routes/emailDeliveryWebhook.test.ts` "is mounted at the actual callsite ..." (expected, caused by my APP-05 change; one-line fix below).
  2. `routes/integrations.test.ts` flaked in 2 of 6 batch runs (different test each time) and passed 4/4 when run alone. `routes/integrations.ts` is being modified by another agent right now (it is in the modified list), so I attribute this to that concurrent edit. I did not touch it.
- `node scripts/check-ops-security.cjs`: "Operational security contract passed."
- `NODE_OPTIONS=--max-old-space-size=4096 npx tsc --noEmit`: no errors in my files. The only errors were in `src/services/maintenanceService.test.ts` (`workOrderAudit` missing on `MockPrismaClient`), another agent's file.
- `npm run lint`: 0 errors/warnings in my files. It reports 1 error in `src/__tests__/integration/tenantNegativeHarness.ts:119` and 2 warnings in `src/services/timeEntryService.ts`, neither touched by me.

## Files modified or created

Modified:
- `backend/src/middleware/apiKeyAuth.ts`
- `backend/src/routes/apiKeys.ts`
- `backend/src/routes/apiKeys.test.ts`
- `backend/src/services/apiKeyScope.ts` (comment only)
- `backend/src/routes/qrCodes.ts`
- `backend/src/routes/qrCodes.test.ts`
- `backend/src/socket/socketServer.ts`
- `backend/src/socket/socketServer.test.ts`
- `backend/src/index.ts` (socket origin policy, JSON limit + translator, CORS https tightening)
- `backend/src/middleware/sanitize.ts`
- `backend/src/middleware/sanitize.test.ts`
- `backend/src/utils/encryption.ts`
- `backend/src/utils/encryption.test.ts`
- `backend/src/middleware/validators.ts` (`validateDocumentUrl`, certificate create/update)
- `backend/src/routes/certificates.ts` (renew validator, import)
- `backend/src/routes/compliance.ts` (check update validator, import)

Created:
- `backend/src/utils/apiKeyHash.ts` (a new non-test source file; needed because the two obvious homes are mocked by tests I do not own)
- `backend/src/middleware/apiKeyAuth.test.ts`
- `backend/src/routes/documentUrl.validation.test.ts`
- `backend/src/index.bodyLimit.test.ts`
- `docs/audit/_raw/fix-apikey-hardening.md` (this report)

## Changes needed in files I do not own

1. `backend/src/routes/emailDeliveryWebhook.test.ts:257` (REQUIRED, the suite is red without it): change
   `indexSource.indexOf("app.use(express.json({ limit: '10mb' }))")` to
   `indexSource.indexOf('app.use(express.json({ limit: JSON_BODY_LIMIT }))')`.
2. `backend/prisma/schema.prisma` (`ApiKey.keyHash` comment, line 3461): update "bcrypt hash of actual key" to "sha256 hex of the key (legacy rows: bcrypt, start with $2)". Comment only, no migration.
3. `backend/src/services/mobileAttachmentService.ts:228-232`: apply the same GCM pinning as APP-06 (`authTagLength: 16`, reject `iv.length !== 12 || tag.length !== 16`).
4. Frontend (another agent): stop writing `uploads/<name>` into `documentUrl` (`CertificateCreate.tsx:193`); see APP-03 compatibility risk.
5. `backend/src/middleware/mobileBoundary.test.ts:112` comment still says "generic 10mb parser" (stale wording only, test passes).
