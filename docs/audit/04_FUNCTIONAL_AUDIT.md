# 04 - Functional and Integration Audit

Neryth (multi-tenant maintenance SaaS for ship operators). Audit branch `audit/full-system-audit-20261114`, cut from `53d6ee9f`. Date 2026-11-14. Linked from `docs/audit/00_EXECUTIVE_SUMMARY.md`.

Precedence: `docs/audit/_raw/lead-decisions.md` overrides every other input.

Status vocabulary (exactly one per finding): `FIXED & VERIFIED`, `IMPLEMENTED — AWAITING VERIFICATION`, `IDENTIFIED — NOT FIXED`, `BLOCKED — ACCESS REQUIRED`, `REQUIRES APPROVAL`, `RECOMMENDATION ONLY`.
`FIXED & VERIFIED` is used only where a fix report or lead-decisions records a regression test that failed before and passed after; the commit hash is always given. Items that `lead-decisions.md` lists as product decisions are `IDENTIFIED — NOT FIXED (product decision)`. A dagger (†) means a scope limit is stated in the detail block.

---

## 1. Scope, method and limits

- **Scope.** Functional workflows and integrations of the web application and API: feature inventory, workflow tracing, integration behaviour (timeouts, retries, webhook validation, failure behaviour), list pages and i18n. Fixes covered: commit `ab4e1779` (scheduler, work-order history, webhook, Turnstile, report exporter), `9ce0ba3f` (raw body for the inbound webhook) and `2fc11c37` (frontend: FUN-06, FUN-07, FUN-08).
- **Method.** Static code reading only: no running server, no database, no network. Class tags: Confirmed (code proves it), Potential (needs runtime proof; the test is named), Design gap (works as coded but the product promise is not met), Optional. Evidence tags in the detail blocks: **[V]** = the lead audit agent read the code path and the cited `file:line`; **[S]** = reported by a delegated read-only sub-audit (integrations; i18n and list pages) and not independently confirmed unless marked "re-checked".
- **Fix verification.** Fixes were exercised with unit tests, opt-in real-PostgreSQL suites on synthetic tenants (disposable local databases) and, for the frontend, Testing Library tests written red first. "Failed before" results come from putting the pre-fix file back from `git show HEAD:<path>` (read-only), running the new tests, and restoring the fixed file.
- **Limits.**
  - Everything that needs a running stack is unverified: runtime proof of the Potential findings, the mobile offline path, the scheduler under real time zones, provider behaviour (SendGrid, Cloudflare, S3, push). The manual script is in section 11.
  - Not traced: checklist templates (`checklists.ts`), `search.ts` facility scoping, shifts and handover details, ranks, branding and custom-domain verification, AI chat/RAG content paths, survey findings and closure evidence, god-dashboard UI behaviour, mobile client code beyond the route list.
  - The opt-in real-database suites do not run in default CI unless the environment variable is set; CI now sets it for the four new suites only (`6d3c15ea`, see CI-NEW-01).
  - Visual and browser checks of the frontend fixes (A11Y/UX items outside this document) are listed in `fix-frontend.md` and not repeated here.

---

## 2. Summary

Register rows: 67 (65 original findings counting FUN-23a to FUN-23i individually, plus FUN-NEW-01 and INT-23). `functional.md` counted INT-23 as a cross-reference to FUN-05 and excluded it (15 High, 33 Medium, 17 Low); this document counts it as a row because it carries its own ID, giving 16 High, 34 Medium, 17 Low after adding FUN-NEW-01.

| Severity | FIXED & VERIFIED | IMPLEMENTED — AWAITING VERIFICATION | IDENTIFIED — NOT FIXED | BLOCKED — ACCESS REQUIRED | REQUIRES APPROVAL | RECOMMENDATION ONLY | Total |
|---|---|---|---|---|---|---|---|
| High | 8 | 2 | 6 | 0 | 0 | 0 | 16 |
| Medium | 0 | 0 | 34 | 0 | 0 | 0 | 34 |
| Low | 0 | 0 | 17 | 0 | 0 | 0 | 17 |
| **Total** | **8** | **2** | **57** | **0** | **0** | **0** | **67** |

- Of the 57 `IDENTIFIED — NOT FIXED`, six are product decisions (all High): FUN-01, FUN-04, FUN-05, FUN-09, INT-01, INT-23.
- FIXED & VERIFIED: FUN-02, FUN-03, FUN-06, FUN-07, FUN-08, INT-02, INT-04, INT-05.
- IMPLEMENTED — AWAITING VERIFICATION: INT-03, FUN-I18N-04.
- Every Medium and Low finding is open. No input assigns `REQUIRES APPROVAL` or `RECOMMENDATION ONLY` to a functional finding, so none is shown.
- FUN-NEW-01 (Medium) needs verification before anything else is decided.

---

## 3. Feature inventory (as discovered)

Legend. **Implemented**: a route, a service and a UI (or by-design API only) exist and the traced path works end to end in the code as read. **Partial**: works for part of the promise. **Not wired**: code exists but no caller, trigger or UI makes it function end to end. Tests: a `*.test.ts` for the route or service exists in the repo (not all were run by the functional audit).

| Module | Status | Notes |
|---|---|---|
| Auth, session, 2FA (`auth.ts`, `adminAuth.ts`) | Implemented | Mobile has its own auth. `GET /auth/verify-email` redirects to the SPA; only POST consumes the token |
| Self-registration / evaluation (`registration.ts`) | Implemented, defects | Register, e-mail verification, platform-admin approval, 30-day evaluation (2 users, 1 facility). Gated by env. FUN-14 |
| Subscription and plan limits | Partial | Plans are set by a platform admin. **No billing provider is wired** (Paddle is a readiness evaluator only). Section 9 |
| Users and invitations (`tenantAccess.ts`) | Implemented | Quota re-checked under tenant row lock |
| Personnel (legacy), ranks, shifts | Partial | `POST /personnel`, bulk approve/delete, restore, reset-password, resend-confirmation have no frontend caller (superseded by tenantAccess) |
| Facilities, facility types, sector presets | Implemented, defects | FUN-15, FUN-16 |
| Fleet / sites | Implemented | Gated by `checkFacilityFeature('FLEET')`; CLAUDE.md lists Fleet as universal |
| Systems, parts, BOM | Implemented | No standalone asset page; read-only on mobile |
| Running hours | Implemented | Monotonic counter enforced. No route test file |
| Measurements (manual) | Implemented | `GET /measurements` has no UI consumer |
| QR / scan | Implemented | Web and mobile |
| Documents, manuals, RAG ingest | Implemented | Upload, BullMQ malware scan, only `CLEAN` downloads. Retry endpoints have no UI |
| Planned maintenance (calendar, generator) | Implemented after fixes | Generator fixed (FUN-02, FUN-03). Counter-based PM not wired (FUN-09) |
| PM thresholds (counter-based) | **Not wired** | No frontend caller; only `POST /pm-thresholds/check` triggers it; nothing calls it from running-hours entry; one-shot |
| Work orders | Implemented, defects | State machine `workOrderService.ts:342`. FUN-12, FUN-13, FUN-22 |
| Checklists | Implemented | Mobile partial |
| Time tracking (`timeEntries.ts`) | **Not wired** | Backend only; `WorkOrderTimer.tsx` is imported by no page; paths are mounted with a doubled prefix (`/time-entries/time-entries/...`). FUN-19 |
| SLA | **Not wired** | Configs can be created; never attached to work orders. FUN-01 |
| Inventory | Implemented | Idempotent command model, no negative stock |
| Suppliers | Implemented | No route test |
| Material requests, purchase orders, receiving | Implemented | `GET /procurement/reconciliation` and `/procurement-inbox/approvals` have no UI consumer |
| Certificates | Partial | No expiry job, no reminders. FUN-04 |
| Surveys | Partial | Same; no service or route test. FUN-04 |
| Compliance | Implemented | Headline percentage fixed (FUN-06) |
| Dashboard | Implemented | 30 s in-process cache; no test file |
| Reports | Partial | Export locale/currency (FUN-I18N-04), CSV negatives (FUN-17) |
| Predictions / AI | Implemented | AI kill switch and plan quota. FUN-18 |
| Notifications (in-app, SSE) | Partial | In-app and mobile push only; e-mail not wired (FUN-05) |
| Notification preferences | **Not wired** | API only, no UI; honoured only by the procurement outbox |
| Search | Implemented | No test file |
| API keys, External API, Zapier | Implemented, defects | INT-06, INT-08, INT-19 |
| Inbound integration webhook | Implemented after fixes | INT-02, INT-04 fixed; INT-03 implemented |
| Outbound webhooks | **Not wired** | Never emitted. INT-01 |
| Branding, custom domain | Implemented | Plan flag `customDomain` |
| Support, feedback, error report | Implemented | |
| Demo seed | Implemented | Trial tenants only |
| Admin plane (tenant side and `god-dashboard/`) | Implemented / **not deployed** | Every mutating route carries audited admin permission and step-up. `god-dashboard/` is built in CI and deployed nowhere; `admin.neryth.com` is served by the main SPA bundle (product decision: adopt or delete) |
| Running-hour work-order creation | **Not wired** | Hours-based due state only produces notifications. FUN-09 |
| Operational e-mail dispatch | **Not wired** | 24 of 25 `send*Email` functions have no caller; `notificationDispatcher.ts` is imported by no production file. FUN-05 |
| Billing provider | **Not wired** | None |

Dead or unreachable (grep of the frontend API layer against the route mount table: 344 frontend call sites versus 412 backend routes at the time of reading; later check script: 351 client calls matched 459 routes). Frontend calls with no backend route: none. Backend routes with no client (web or mobile): `pm-thresholds/*`, `time-entries/*`, `notification-preferences/*`, legacy `personnel` mutators, `predictions/*` detail endpoints (only `dashboard-summary` used), direct document/manual download, `POST /sla/attach`, `GET /measurements`, `POST /webhooks/:id/replay`, `POST /api-keys/:id/rotate`, `POST /integrations/webhook/receive` (external sender by design), `GET /procurement/reconciliation`, `GET /procurement-inbox/approvals`. Dead code: `services/notificationDispatcher.ts`, 24 dead e-mail senders, the `offlineAPI.ts` mutation layer (Electron adapter hard-disabled), `WorkOrderTimer.tsx`; the `ON_HOLD` work-order status has no code path that sets it.

---

## 4. Workflow-by-workflow results

| Workflow | Result | IDs |
|---|---|---|
| Registration, verification, approval, evaluation | Gating traced sound: Turnstile, strict body keys, consent versions, verification token consumed in one locked transaction, expired and unknown tokens share one response, activation needs platform-admin approval. Defects: same-e-mail re-registration returns 500; a workspace-code clash replies "check your email" and sends nothing; 500-versus-202 oracle for "e-mail already used" | FUN-14 |
| Planned maintenance: generate, complete, approve, next due | Generator was creating a duplicate planned work order every day until approval, ignored soft-delete and archived facilities, and could double-insert across processes. Now one work order per part and due cycle under an advisory lock; real-database test of the full flow (generate, start, complete, 3 days unapproved: still 1, approve, next window) gives exactly 2 work orders, the second with the new due date. Open: approving an older or future record rewinds or jumps the schedule; removing an approved record does not roll the part back; day boundaries mix local time and UTC | FUN-02 and FUN-03 fixed; FUN-10, FUN-11, FUN-20 open |
| Counter-based PM (running hours to work order) | Does not work end to end: hours-based due state only produces notifications; the one trigger endpoint has no caller; a threshold fires once | FUN-09 (product decision) |
| Work-order lifecycle | State machine in place; completion is atomic (version and status CAS, checklist and timer guards, maintenance record in the same transaction). History rows now written for status, complete, assign, approve. Open: cancel and delete strand consumed materials; the server does not restrict who may cancel or start; mislabelled buttons; `ON_HOLD` unreachable | FUN-12, FUN-13, FUN-22, FUN-24; DB-01 (see `03_DATABASE_AUDIT.md`) |
| Work-order Kanban and lists | Kanban was built from the first 20 rows and omitted DRAFT; now one query per status column up to 100 rows with true totals. Open: certificates list capped at 50, unbounded lists, missing tie-break sorts, unvalidated `limit`/`page` | FUN-07 fixed; FUN-23a to FUN-23i open |
| Material consumption and return with inventory | Traced sound: idempotency-key command, payload hash, CAS on item version, immutable stock movement, no negative stock, replay returns the stored result | none (low-stock audience: FUN-21) |
| Procurement: material request, PO, receiving | Traced sound: row locks in a stable order, over-receipt rejected, partial receipts, stock versus non-stock disposition, idempotent; durable PO cancel refuses receipt activity. PO list page pager was stuck on an empty page after a filter change; now fixed | FUN-08 fixed |
| Running-hours entry | Counter cannot go backwards; compare-and-set; facility scope enforced | none |
| Maintenance record review | Locks user, facility, assignment and work order; CAS on part version; rejected review corrects next due. Defects when approving out of order | FUN-10, FUN-11 |
| SLA | Broken end to end: configuration only, never attached, `respondedAt`/`resolvedAt` never written, escalation never runs | FUN-01 (product decision) |
| Certificates, surveys, compliance | Stored certificate status goes stale; no reminders; facility filter versus feature gate disagree; compliance headline was always 0 or 1 and is now correct | FUN-04 (product decision), FUN-15, FUN-06 fixed, FUN-23a |
| Notifications and e-mail | In-app rows and mobile push only; no operational e-mail; preferences ignored; titles are server-written English | FUN-05 (product decision), FUN-I18N-02, FUN-21 |
| Reports and export | Locale and currency were hard-coded `tr-TR`/`TRY`; exporter now neutral by default and accepts locale and currency, the route still builds a `tr-TR` header; CSV corrupts negative numbers; reports exclude work orders with NULL or inactive facility | FUN-I18N-04, FUN-17, DB-26 |
| Inbound integration webhook | Was blocked by CSRF, signed over a re-serialised body, and not idempotent. Now exempt from CSRF on both mount paths, HMAC over raw bytes, one transaction with mapping lookup first, replay key released on failure. Still open: SQL-injection heuristic rejects normal text, Redis replay check can hang | INT-02, INT-04 fixed; INT-03 implemented; INT-07, INT-11 open |
| Outbound webhooks | Subscriptions, ping and test work; no event is ever emitted | INT-01 (product decision), INT-12, INT-13 |
| External API and Zapier connector | Scoped REST with idempotency keys; connector default base URL points to a host that does not exist; idempotency-key field mismatch | INT-06, INT-08, INT-19 |
| Time tracking | Backend only; an API-started timer blocks work-order completion with no UI to stop it | FUN-19 |
| Plan quotas | Traced sound: user, facility and storage limits re-checked under tenant row lock at commit | none |
| Admin plane | Traced sound: every mutating tenant, user and domain route carries audited permission and step-up; no tenant hard-delete route exists | none |
| Document availability | Only `CLEAN` documents download; the UI shows scan status | none |
| Facility isolation in dashboard counts | Every count applies accessible facility ids and `facility.isActive` | none |
| Facilities list | Parts count always 0, deleted systems counted, archived facilities invisible | FUN-16 |
| Predictions | Aggregates skip the soft-delete filter | FUN-18 |
| Mobile sync | Architecture only: idempotent batches and commands with recovery receipts; no conflict defects found by reading; no runtime proof | manual test 15 |
| i18n | Structure sound: 11 locales, zero missing or extra keys, no `t()` key missing from `en.json` (3,163 static calls), selector matches files, RTL `dir` set. Content defects below | FUN-I18N-01 to FUN-I18N-11 |

---

## 5. Integration matrix

Static reading; nothing was run. "Failure behaviour" is what the code does when the provider is down or slow. IDs refer to section 6.

| Service | Purpose | Config validation | Timeout | Retry | Webhook validation | Failure behaviour | Status |
|---|---|---|---|---|---|---|---|
| SendGrid / SMTP (`config/email.ts`) | Invitations, verification, resets, security events, procurement outbox, feedback | Sender policy and `SMTP_PASS` required; `SMTP_HOST` enforced only by Compose `:?`; without a host a `jsonTransport` reports "accepted" while sending nothing | 20 / 20 / 45 s | 3 attempts on SMTP 4xx only, 1 s and 2 s backoff; unknown state not retried | n/a | Invitations deferred through the durable outbox; password reset is fire-and-forget; deterministic Message-ID | INT-16 IDENTIFIED — NOT FIXED; operational alerts INT-23 / FUN-05 (product decision) |
| SendGrid event webhook | Delivery and bounce events | Key pair both-or-neither at boot | n/a | SendGrid retries on 503 | ECDSA P-256 over timestamp + raw body, 300 s window, no nonce; event-id dedupe | One unmapped or odd event rejects the whole batch with 400 | INT-14 IDENTIFIED — NOT FIXED |
| OpenAI / Anthropic / Ollama | RAG chat, embeddings, predictions | Kill switch; credentials checked lazily (an empty key boots) | 30 s; 90 s stream | 3 attempts on 408/409/425/429/5xx; local token budget | n/a | Request fails fast; Ollama embeddings are broken | INT-10, INT-16 IDENTIFIED — NOT FIXED |
| Sentry | Error reporting | Release SHA when a DSN is set; DSN optional | 2 s flush | SDK | n/a | Silent | INT-18 IDENTIFIED — NOT FIXED |
| Cloudflare Turnstile | Bot check on login and registration | Production needs secret, hostnames, action | **5 s** (was none) | none | Hostname and action checked | Fails closed (`verification-unavailable`) on timeout or network error | INT-05 FIXED & VERIFIED (`ab4e1779`) |
| Paddle / billing | none | Readiness evaluator only; no checkout, webhook or SDK | n/a | n/a | No endpoint | n/a | Not wired (section 9) |
| S3 / B2 storage | Files; B2 = backup bucket | Production S3 needs https origin and distinct bucket | SDK default (no `requestHandler` timeouts) | SDK, 3 | n/a | Request fails or hangs | INT-17 IDENTIFIED — NOT FIXED |
| ClamAV | Upload malware scan | Config bounded, signature age enforced | 3 s connect, 30 s scan | BullMQ 3, exponential | n/a | Scan FAILED goes to the reconciliation worker | no finding |
| Push APNs / FCM | Field wake-ups | Issues computed, not fatal | 3 s / 10 s | none | n/a | Best effort; `RETRYABLE` and `REJECTED` dropped | INT-20 IDENTIFIED — NOT FIXED |
| External API / Zapier | Scoped REST for customers | Plan gate at request | n/a | Connector `ThrottledError` | API-key auth (`gemi_` bearer); `Idempotency-Key` honoured | Per-key 429; per-process fixed 1 h window | INT-06, INT-08, INT-19 IDENTIFIED — NOT FIXED |
| Inbound integration webhook | Create work orders from an external system | n/a | n/a | n/a | HMAC-SHA256 over the exact raw bytes; replay key 10 min; exempt from CSRF; 60 requests per minute per IP | Idempotent through the `(integrationId, externalWOId)` mapping; Redis replay check can hang | INT-02 and INT-04 FIXED & VERIFIED, INT-03 IMPLEMENTED — AWAITING VERIFICATION, INT-07 and INT-11 IDENTIFIED — NOT FIXED |
| Outbound webhooks | Customer event notifications | Needs `SECRET_ENCRYPTION_KEY` | 10 s total, 3 s inactivity | 3 attempts, then dead-letter queue (no consumer) | HMAC `sha256=` + timestamp + id; SSRF guard sound (https and public IP only) | **Never triggered** | INT-01 (product decision), INT-12, INT-13 IDENTIFIED — NOT FIXED |
| Redis / BullMQ | Queues, replay guard, revocation | Probe at boot; absent only warns | Probe 3 s | 3, exponential | n/a | Async jobs off, request plane degraded; replay check can hang | INT-11 IDENTIFIED — NOT FIXED |
| pg-boss | Cron jobs, webhook delivery, schedulers | Init failure is swallowed | n/a | `retryLimit: 0` for webhooks | n/a | Webhook worker, work-order generation, notification drain, subscription lifecycle and SendGrid sender silently off; `/health/ready` does not check it | INT-15 IDENTIFIED — NOT FIXED |
| SSE / Socket.IO | Realtime | n/a | Ping 25 / 60 s | Client reconnect | JWT | Single process only (no Redis adapter) | INT-21 IDENTIFIED — NOT FIXED |

Not wired at all (corrections to CLAUDE.md-style expectations): Paddle, Backblaze B2 beyond the backup bucket name, maps and analytics, SendGrid HTTP API (SMTP and the event webhook only).

---

## 6. Findings register

IDs are the original IDs. Sub-findings FUN-23a to FUN-23i are registered individually (their parent FUN-23 is not a separate row).

| ID | Severity | Class | Area | One-line description | Status |
|---|---|---|---|---|---|
| FUN-01 | High | Design gap / Confirmed | SLA | SLA module never attaches an SLA to a work order; `respondedAt`/`resolvedAt` never written | IDENTIFIED — NOT FIXED (product decision) |
| FUN-02 | High | Confirmed | Planned maintenance | Generator created a duplicate work order every day until the previous one was approved | FIXED & VERIFIED (`ab4e1779`) |
| FUN-03 | High | Confirmed | Planned maintenance | Scheduler on the unscoped client: soft-deleted rows live, archived facilities generate work, assignee unchecked | FIXED & VERIFIED † (`ab4e1779`) |
| FUN-04 | High | Confirmed | Certificates, surveys | Expiry never evaluated; stored status goes stale; no reminders | IDENTIFIED — NOT FIXED (product decision) |
| FUN-05 | High | Confirmed | Notifications | Operational e-mail and notification preferences are dead code | IDENTIFIED — NOT FIXED (product decision) |
| FUN-06 | High | Confirmed | Compliance UI | Compliance headline percentage always 0 or 1 | FIXED & VERIFIED (`2fc11c37`) |
| FUN-07 | High | Confirmed | Work-order UI | Kanban built from the first 20 rows, omits DRAFT/CANCELLED | FIXED & VERIFIED † (`2fc11c37`, up to the server cap of 100 per column) |
| FUN-08 | High | Confirmed (code) | PO list UI | PO list stuck on an empty page after a filter change | FIXED & VERIFIED (`2fc11c37`) |
| FUN-09 | High | Design gap | PM, running hours | Counter-based PM never produces work orders; thresholds one-shot and unreachable | IDENTIFIED — NOT FIXED (product decision) |
| FUN-10 | Medium | Confirmed | Maintenance review | Approving an older or future record rewinds or jumps the part's schedule and hours | IDENTIFIED — NOT FIXED |
| FUN-11 | Medium | Confirmed | Maintenance, parts | Deleting an approved record does not roll back part dates; interval change does not recompute next due | IDENTIFIED — NOT FIXED |
| FUN-12 | Medium | Confirmed | Work orders | Cancelling or deleting a work order strands consumed materials; delete is non-atomic | IDENTIFIED — NOT FIXED |
| FUN-13 | Medium | Confirmed | Work orders, RBAC | Server does not restrict who may cancel or start a work order; the UI does | IDENTIFIED — NOT FIXED |
| FUN-14 | Medium | Confirmed | Registration | Same-e-mail re-registration returns 500; workspace collision says "check your e-mail" with nothing sent | IDENTIFIED — NOT FIXED |
| FUN-15 | Medium | Confirmed (code) | Certificates, gating | Certificates facility filter and feature gate disagree (403 or wrong rows) | IDENTIFIED — NOT FIXED |
| FUN-16 | Medium | Confirmed | Facilities | Facilities list: parts count always 0, deleted systems counted, archived facilities invisible | IDENTIFIED — NOT FIXED |
| FUN-17 | Medium | Confirmed | Reports | Report CSV corrupts negative numbers (leading apostrophe) | IDENTIFIED — NOT FIXED |
| FUN-18 | Medium | Confirmed | Predictions, tenancy | Aggregates and `groupBy` skip the soft-delete filter | IDENTIFIED — NOT FIXED |
| FUN-19 | Medium | Design gap | Time tracking | Time tracking exists only in the backend; an API-started timer blocks completion | IDENTIFIED — NOT FIXED |
| FUN-20 | Medium | Potential | PM, notifications | Day boundaries mix local time and UTC | IDENTIFIED — NOT FIXED |
| FUN-21 | Medium | Design gap | Inventory alerts | Low-stock alerts reach only company ADMINs and only on the crossing | IDENTIFIED — NOT FIXED |
| FUN-22 | Low | Confirmed | Work-order UI | Action buttons mislabelled; no restore or pause UI | IDENTIFIED — NOT FIXED |
| FUN-23a | Medium | Confirmed [S] | Certificates list | Capped at 50, no pager; stats card shows the company total | IDENTIFIED — NOT FIXED |
| FUN-23b | Medium | Confirmed [S] | Maintenance list | Status dropdown counts come from the loaded page (20 rows) | IDENTIFIED — NOT FIXED |
| FUN-23c | Medium | Confirmed [S] / Potential | Pagination | Paginated sorts lack an `id` tie-break: rows may duplicate or skip across pages | IDENTIFIED — NOT FIXED |
| FUN-23d | Medium | Potential [S] | Lists | Unbounded lists, no pagination or cap: inventory, material requests, personnel, surveys, manuals, suppliers | IDENTIFIED — NOT FIXED |
| FUN-23e | Medium | Potential [S] | Validation | `limit`, `page`, `status` not validated in certificates and work orders: bad values give Prisma 500 | IDENTIFIED — NOT FIXED |
| FUN-23f | Low | Confirmed [S] | Work-order stats | Stat cards versus list scope differ for non-admins; a stats error blanks the list | IDENTIFIED — NOT FIXED |
| FUN-23g | Low | Confirmed [S] | Lists UX | No list keeps filters or page in the URL; no search debounce; Personnel placeholder promises e-mail search | IDENTIFIED — NOT FIXED |
| FUN-23h | Low | Confirmed [S] | Admin | Admin tenant selector shows at most 100 tenants | IDENTIFIED — NOT FIXED |
| FUN-23i | Low | Confirmed [S] | Inventory | Dead `limit: 500` parameter sent to inventory | IDENTIFIED — NOT FIXED |
| FUN-24 | Low | Confirmed | Work orders, cache | `ON_HOLD` unreachable; archived facilities hidden; 30 s dashboard cache is per process | IDENTIFIED — NOT FIXED |
| FUN-NEW-01 | Medium | Potential | Certificates | `CertificateCreate` stores `documentUrl = uploads/<file name>`; whether the file is uploaded and retrievable was not traced | IDENTIFIED — NOT FIXED (needs verification) |
| FUN-I18N-01 | Medium | Confirmed | i18n | `surveys.selectFacilityHint` shows a literal `{{facility}}` in tr, de, ja, ru, ar | IDENTIFIED — NOT FIXED |
| FUN-I18N-02 | Medium | Confirmed | i18n | In-app notification title and message are server-written English | IDENTIFIED — NOT FIXED |
| FUN-I18N-03 | Medium | Confirmed | i18n | All about 30 e-mail templates English-only; no per-user locale | IDENTIFIED — NOT FIXED |
| FUN-I18N-04 | High | Confirmed | i18n, reports | Report PDF/CSV export hard-codes `tr-TR` and `TRY`; exporter fixed, tenant locale/currency does not exist, route still `tr-TR` | IMPLEMENTED — AWAITING VERIFICATION † (`ab4e1779`) |
| FUN-I18N-05 | Medium | Confirmed | i18n | Number, date, currency formatting bypasses the shared helpers (hard `en-US`, hard `$`, no-arg `toLocale*`) | IDENTIFIED — NOT FIXED |
| FUN-I18N-06 | Medium | Confirmed | i18n (tr) | Turkish "survey" has two terms (`Anket` and `Sorvey`) | IDENTIFIED — NOT FIXED |
| FUN-I18N-07 | Low | Confirmed | i18n (tr) | Turkish wording defects (exit impersonation, cancel, waiting, password terms, inventory terms) | IDENTIFIED — NOT FIXED |
| FUN-I18N-08 | Low | Confirmed | i18n (ru, ar) | Russian and Arabic plural categories missing | IDENTIFIED — NOT FIXED |
| FUN-I18N-09 | Low | Confirmed | i18n | About 20 hard-coded English toasts | IDENTIFIED — NOT FIXED |
| FUN-I18N-10 | Medium | Confirmed | i18n, errors | Backend error text replaced by generic text for non-English UI; only 38 `errors.*` codes versus about 362 backend codes | IDENTIFIED — NOT FIXED |
| FUN-I18N-11 | Low | Confirmed | i18n (RTL) | 335 physical left/right classes versus 66 logical; search icon overlaps text in Arabic | IDENTIFIED — NOT FIXED |
| INT-01 | High | Confirmed [V] | Outbound webhooks | Outbound webhooks never fire (`dispatchWebhook` has no production caller) | IDENTIFIED — NOT FIXED (product decision) |
| INT-02 | High | Confirmed [V] | Inbound webhook | Inbound integration webhook blocked by CSRF | FIXED & VERIFIED (`ab4e1779`) |
| INT-03 | High | Confirmed [S] | Inbound webhook | HMAC computed over `JSON.stringify(req.body)` after sanitising | IMPLEMENTED — AWAITING VERIFICATION (`9ce0ba3f`, `ab4e1779`) |
| INT-04 | High | Confirmed [S] | Inbound webhook | Inbound `CREATE_WORK_ORDER` not idempotent or atomic | FIXED & VERIFIED † (`ab4e1779`) |
| INT-05 | High | Confirmed [V] | Turnstile | Turnstile verify had no timeout (login could hang) | FIXED & VERIFIED (`ab4e1779`) |
| INT-06 | Medium | Confirmed | Zapier | Connector default base URL points to a host Caddy does not serve; README lists unregistered triggers | IDENTIFIED — NOT FIXED |
| INT-07 | Medium | Confirmed | Input sanitising | SQL-injection heuristic rejects normal text; XSS stripping rewrites stored `<` and `>` | IDENTIFIED — NOT FIXED |
| INT-08 | Medium | Confirmed | Zapier | Idempotency-key field accepts input the backend rejects; static keys collapse runs | IDENTIFIED — NOT FIXED |
| INT-09 | Medium | Confirmed | Logging | Logged `Error` objects serialise to `{}`; provider failures are invisible | IDENTIFIED — NOT FIXED |
| INT-10 | Medium | Confirmed | AI | Ollama embeddings broken (LLM class cast to `Embeddings`) | IDENTIFIED — NOT FIXED |
| INT-11 | Medium | Potential | Redis | Redis replay check can hang | IDENTIFIED — NOT FIXED |
| INT-12 | Medium | Design gap | Outbound webhooks | Delivery semantics weak (matter once INT-01 is fixed) | IDENTIFIED — NOT FIXED |
| INT-13 | Medium | Confirmed | Webhooks CRUD | Creation ping unsigned; PUT accepts http while delivery needs https; no secret rotation | IDENTIFIED — NOT FIXED |
| INT-14 | Medium | Potential | SendGrid | One bad event rejects a whole SendGrid batch | IDENTIFIED — NOT FIXED |
| INT-15 | Medium | Design gap | pg-boss, readiness | pg-boss init failure swallowed; readiness ignores it; cutover `blocked` default | IDENTIFIED — NOT FIXED |
| INT-16 | Low | Design gap | Config | Late or absent config checks (AI credentials, `SMTP_HOST`, invitation transport) | IDENTIFIED — NOT FIXED |
| INT-17 | Low | Confirmed / Potential | S3 storage | `S3Client` has no timeouts; Caddy CSP has no bucket host | IDENTIFIED — NOT FIXED |
| INT-18 | Low | Potential | Sentry | Init order, no-op request handler, `ignoreErrors` drops real errors | IDENTIFIED — NOT FIXED |
| INT-19 | Low | Potential | Rate limits | API-key limiter per process, fixed 1 h window; shared egress IPs share a bucket | IDENTIFIED — NOT FIXED |
| INT-20 | Low | Design gap | Push | Push is fire-and-forget; readiness needs both APNs and FCM; push-token key is `JWT_SECRET` | IDENTIFIED — NOT FIXED |
| INT-21 | Low | Design gap | Realtime | SSE and Socket.IO in-process, no Redis adapter: single replica only | IDENTIFIED — NOT FIXED |
| INT-22 | Low | Confirmed | API-created work orders | API and webhook work orders skip the snapshot columns `createWorkOrder` fills | IDENTIFIED — NOT FIXED |
| INT-23 | High | Confirmed [V] | E-mail | Outbound e-mail channel for operational alerts unused (cross-reference of FUN-05) | IDENTIFIED — NOT FIXED (product decision) |

---

## 7. Detail blocks: High, Medium and fixed findings

Format: Problem · Impact · Root cause · Change made (commit, files) or proposed change · Tests / verification · Before/after evidence · Risk level of the change · Status. Risk statements for proposed changes are this report's assessment from the inputs, not measurements. Line numbers are under `backend/src` or `frontend/src` unless a path says otherwise.

### 7.1 High

#### FUN-01 - SLA module never attaches an SLA to a work order [V]
- **Problem.** `frontend/src/services/api/sla.ts:73` defines `attach` but `pages/SLAs.tsx:46-71` only calls list, breaches, create, update. Backend `slaService.ts:337` `attachSLAToWorkOrder` has one caller, `routes/sla.ts:312`. `createWorkOrder` and `completeWorkOrder` never touch `workOrderSLA`. `respondedAt`/`resolvedAt` (schema `:2309-2310`) are written nowhere. `escalateWorkOrder` (`slaService.ts:428`) has no caller. `reportEngine.ts:348-350` counts `resolvedAt IS NULL AND resolutionDeadline < NOW()` as breached.
- **Impact.** An admin can configure SLAs but no work order gets one: `/sla/breaches` is empty, dashboard `slas` is 0, SLA reports show nothing or the wrong thing, no warning or breach notification exists. See section 9.
- **Root cause.** Attach is a manual manager API with no UI; no lifecycle hook writes response or resolution timestamps; no scheduler escalates.
- **Proposed change.** (a) In `workOrderService.createWorkOrder`, after create, look up the facility's single active `SLAConfig` (the model has no priority key, `schema.prisma:2275`) and create `workOrderSLA` in the same transaction; (b) set `respondedAt` when moving to IN_PROGRESS; (c) set `resolvedAt` in `completeWorkOrder`; (d) add an SLA escalation job in `services/jobQueue.ts`.
- **Tests.** Extend `services/slaService.test.ts` (attach on create, `resolvedAt` on complete) and the work-order create route test.
- **Risk.** Medium: touches work-order creation and completion transactions.
- **Status.** `IDENTIFIED — NOT FIXED` (product decision).

#### FUN-02 - Duplicate planned work order every day until approval [V]
- **Problem.** `utils/workOrderScheduler.ts:50-56` treated only `DRAFT|OPEN|IN_PROGRESS` work orders as "already open". `completeWorkOrder` creates a `PENDING` maintenance record and the part's `nextMaintenanceDate` only advances on approval (`maintenanceService.ts:482-505`), so between completion and approval the part is inside its warning window with no open work order.
- **Impact.** Every 06:00 UTC run (plus the boot run 30 s after start) created another PLANNED work order for the same due cycle and notified admins each time. A cancelled planned work order regenerated the next day. For small crews where nobody holds `canApprove`, work orders pile up forever.
- **Root cause.** Dedupe key was "an active work order exists", not "a work order exists for this due cycle".
- **Change made** (`ab4e1779`, `backend/src/utils/workOrderScheduler.ts` `generatePlannedWorkOrders`): per candidate part, one `prisma.$transaction` that takes `pg_advisory_xact_lock(hashtextextended('planned-work-order:<companyId>:<partId>', 0))`, re-reads the part's `nextMaintenanceDate` under the lock and skips if it moved or the part is gone, skips if a non-deleted work order exists that is open (`DRAFT|OPEN|IN_PROGRESS|ON_HOLD`) or `PLANNED` with `scheduledDate = part.nextMaintenanceDate` in any status, then creates, wrapped in `retryOnWorkOrderNumberCollision`. Check and create are atomic per part and serialised across processes, so boot run, cron and replicas cannot double-create.
- **Decisions.** A CANCELLED planned work order for the current due date is **not** regenerated; a soft-deleted one is. This is an open owner choice (section 10). The unique index was not added (as instructed); the SQL is in `03_DATABASE_AUDIT.md` section 9, item 11 and needs a product decision.
- **Tests.** `utils/workOrderScheduler.postgres.test.ts` (real database): run twice gives 1 work order; 3 concurrent runs over 3 parts give 1 each; 3 days in a row with a fake clock while COMPLETED and unapproved gives 1; CANCELLED same cycle gives 1; ON_HOLD with a different date gives 1; full flow generate, start, `completeWorkOrder`, 3 days unapproved (still 1), `reviewMaintenanceRecord(APPROVED)`, advance into the next window, 3 runs (2 concurrent) gives exactly 2 work orders, the second with `scheduledDate` = the new `nextMaintenanceDate`. Mock tests in `utils/utils.test.ts`: lock before check before create, due-date-moved skip, where clause.
- **Before/after.** 9 of 15 real-database tests failed on the pre-fix scheduler (e.g. `expected [3 orders] to have a length of 1`). After: 15/15.
- **Remaining risk.** A user who edits a generated work order's `scheduledDate` while it is COMPLETED or CANCELLED could allow one regeneration. A REJECTED maintenance record leaves the part due and the COMPLETED work order for that date blocks regeneration; the user must redo the work manually (product decision needed, section 10).
- **Risk of the change.** Medium: scheduled path with advisory locks; the real-database suite is opt-in outside CI's new step.
- **Status.** `FIXED & VERIFIED` (`ab4e1779`).

#### FUN-03 - Scheduler on the unscoped client [V]
- **Problem.** The scheduler imports the raw `prisma` (no soft-delete extension). The open-work-order include had no `deletedAt: null` (a user-deleted DRAFT/OPEN auto work order blocked regeneration for that part permanently); the overdue query had no `deletedAt: null` (assignees of a deleted overdue work order were notified daily); archived facilities (`isActive: false`) still produced work orders and notifications nobody could open; the assignee was `part.assignments[0]` with no `isActive`, role or facility check; no unique constraint, so boot run and cron could both pass the check.
- **Impact.** PM silently stops for a part after someone deletes its generated work order; ghost notifications; work orders on archived facilities and assigned to deactivated users.
- **Root cause.** Unscoped client used by design without the matching filters.
- **Change made** (`ab4e1779`): `backend/src/utils/notifications.ts` gains `schedulablePartWhere(now)` (live part, system, facility; `facility.isActive: true`; company active, not suspended, subscription valid), `loadCompanyAdmins` (admins also need `deletedAt: null`), keyset-paginated reads (`take 500`), `select` instead of `include company`, per-company dedupe sets, and a `createdAt >= start of the local day` bound on the dedupe query. `workOrderScheduler.ts`: same filters and batches; the overdue scan has `deletedAt: null`, `assignedToId` not null, excludes work orders on archived or deleted facilities (work orders with no facility are still notified, as before); the assignee is the first active, non-deleted `PartAssignment` of the same company (a deactivated user no longer receives generated work; the work order becomes an unassigned DRAFT). ON_HOLD is treated as open but never overdue, consistent with `getWorkOrderStats`.
- **Cross-tenant write safety.** Every row written takes `companyId` from `part.system.facility.companyId`; a part whose own `companyId` disagrees with its facility's company is skipped and logged; the assignee is accepted only if the assignment row's `companyId` equals it; the advisory-lock key, dedupe lookup and create carry that same `companyId`. Proven by mock tests ("never assigns a user from another company", "skips a part whose company disagrees") and a two-tenant real-database test in which every work order, notification and attribution carries only its own tenant's ids. Two existing composite FKs (`parts_system_company_fkey`, `systems_facility_company_fkey`) already make part, system and facility companies agree in the database.
- **Tests.** Real database: soft-deleted generated work order is regenerated (2 rows, 1 live); soft-deleted overdue work order produces no notification while the live control does, and a second run does not re-notify; archived-facility tenant gets none while the control gets one; inactive, suspended or expired-subscription companies get none; deactivated assignee gives an unassigned DRAFT; 505+ parts across a batch boundary lose and repeat nothing. Mock tests assert pagination and `isActive: true`.
- **Before/after.** Same file as FUN-02: soft-delete, archived, overdue and assignee tests failed on the pre-fix scheduler; 15/15 after. Memory reduction not measured.
- **Remaining.** The assignee is checked for active and same company only, not for role or facility assignment (the `validateWorkOrderRelations` equivalent).
- **Risk of the change.** Medium (rewritten query shapes in a scheduled path).
- **Status.** `FIXED & VERIFIED` † (`ab4e1779`). Database-side view: DB-11 and DB-12 in `03_DATABASE_AUDIT.md`.

#### FUN-04 - Certificate and survey expiry never evaluated [V + S]
- **Problem.** `services/jobQueue.ts:224-278` schedules no certificate or survey job. `checkExpiryStatus` (`certificateService.ts:488`) has one caller, the manual admin route `routes/certificates.ts:144`. `status` is computed once at create or update. The list filter and stats use the stored column; dashboard and fleet use live `expiryDate`. No code emits `CERTIFICATE_EXPIRING|EXPIRED|SURVEY_DUE|SURVEY_OVERDUE` notifications. Survey `OVERDUE`/`DUE_SOON` are filterable but never written.
- **Impact.** For maritime tenants (the primary segment) a lapsed class or statutory certificate shows ACTIVE in the list, the Expired filter and the stats until an admin presses "Check expiry"; nobody is reminded before expiry. This is the core compliance promise. See section 9.
- **Root cause.** No scheduled evaluation; e-mail senders exist but are dead (FUN-05).
- **Proposed change.** Add `CERTIFICATE_EXPIRY` and `SURVEY_STATUS` daily jobs in `jobQueue.ts` that call `checkExpiryStatus` per company and create `CERTIFICATE_EXPIRING/EXPIRED` and `SURVEY_DUE/OVERDUE` notifications at 90/60/30/7/0 days with a dedupe key (the `dailyKey` pattern in `utils/notifications.ts`); derive the list filter from `expiryDate` rather than the stored column.
- **Tests.** Extend `services/certificateService.test.ts`; add a job test beside `services/jobQueue.test.ts`.
- **Risk.** Medium (new scheduled jobs and notification volume).
- **Status.** `IDENTIFIED — NOT FIXED` (product decision).

#### FUN-05 - Operational e-mail and notification preferences are dead code [V]
- **Problem.** `services/notificationDispatcher.ts` is imported by no production file. Of 25 senders in `services/emailService.ts` only `sendPasswordResetEmail` has a caller (`routes/personnel.ts:8`); work-order assigned and overdue, SLA warning, certificate expiring, low stock, maintenance overdue, running-hours due, survey due and the rest have none. In-app rows are written with no preference lookup. `/notification-preferences/preferences` has no frontend or mobile consumer; preferences are honoured only by the procurement outbox.
- **Impact.** No work-order-assigned, overdue, low-stock, certificate or maintenance e-mail is ever sent; users cannot opt in or out of anything; the `EMAIL_DEFAULT_ENABLED` list in `notificationPreferences.ts:46` has no effect. In-app is the only channel, plus mobile push for field events. See section 9.
- **Root cause.** Dispatcher built, never connected.
- **Proposed change (decide first).** (a) Wire `createNotification/createBulkNotifications` to call `dispatchNotification` after insert for the mapped types and add a Settings notifications tab calling `GET/PUT /notification-preferences/preferences`; or (b) delete `notificationDispatcher.ts`, the 24 dead senders and the preferences route, and remove promises of e-mail alerts from marketing and docs.
- **Tests.** New `utils/notifications.test.ts` (none exists) for preference-respecting dispatch.
- **Risk.** Medium for (a) (outbound e-mail volume, deliverability); low for (b).
- **Status.** `IDENTIFIED — NOT FIXED` (product decision).

#### FUN-06 - Compliance headline percentage always 0 or 1 [V]
- **Problem.** `Compliance.tsx:71-72` computed `Math.round(totalCompliant / totalChecks)` (no `* 100`), where `totalCompliant` is a count; the API returns `compliantChecks`, `totalChecks` and an integer 0-100 `compliancePercentage` per framework (`complianceService.ts:171-184`).
- **Impact.** 80 % compliance rendered "1 %" for every tenant with frameworks.
- **Change made** (`2fc11c37`, `frontend/src/pages/Compliance.tsx`): sum `compliantChecks` across frameworks and compute `Math.round(totalCompliant / totalChecks * 100)`; zero checks or no frameworks returns 0 without division by zero.
- **Tests.** New `pages/Compliance.test.tsx` (5 tests: no frameworks, zero checks, 4/5, weighted 10/10 + 0/30, all compliant).
- **Before/after.** Red before the fix: `expected '1%' to be '80%'`, `expected '0%' to be '25%'`, `expected '1%' to be '100%'` (3 failed, 2 passed). Green after: 5/5.
- **Risk.** Low (one expression in one page).
- **Status.** `FIXED & VERIFIED` (`2fc11c37`).

#### FUN-07 - Work-order Kanban built from the first 20 rows [V + S]
- **Problem.** `WorkOrders.tsx:134-143` sent `page` only; the backend default limit is 20 (hard cap 100). Kanban grouped that page client-side and showed `OPEN, IN_PROGRESS, ON_HOLD, COMPLETED`; DRAFT and CANCELLED never appeared while the Draft stat card counted them; `ON_HOLD` is never set by any code path.
- **Impact.** Column counts and contents were wrong for any tenant with more than 20 work orders; created DRAFT work orders seemed to vanish in Kanban mode.
- **Change made** (`2fc11c37`, `frontend/src/pages/WorkOrders.tsx`, `frontend/src/hooks/usePageClamp.ts`): in board mode one query per status column (`DRAFT, OPEN, IN_PROGRESS, ON_HOLD, COMPLETED`) with `limit=100`, `page=1` and every active filter; the column header shows the true server total (`pagination.total`); a column with more rows than loaded shows "Showing N of M" (`workOrders.columnShowing`); 5-column grid on `xl`; list-view pager hidden in board mode; list query and stats unchanged. The `ON_HOLD` column is kept (an existing test asserts it). CANCELLED is not a board column.
- **Limit (†, per lead-decisions).** A column with more than 100 work orders shows the first 100 plus the "showing N of M" line; lifting the cap needs a backend change (a board endpoint or higher `limit`). `ON_HOLD` is never produced by any backend transition.
- **Tests.** New `pages/WorkOrders.kanban.test.tsx` (real QueryClient, mocked API): per-column calls at `limit=100` including DRAFT; "showing 100 of 150" only for the over-cap column; true total in the header; filters forwarded to all 5 calls. `WorkOrders.test.tsx` mock extended.
- **Before/after.** Red before: 4/4 failed (no DRAFT card, no indicator, single list call). Green after.
- **Side effect.** Kanban now issues five list requests of up to 100 rows each instead of one of 20 (see `05_PERFORMANCE_REPORT.md`).
- **Risk.** Low to medium (more requests per page view).
- **Status.** `FIXED & VERIFIED` up to the server cap (`2fc11c37`).

#### FUN-08 - PO list stuck on an empty page after a filter change [S, re-checked]
- **Problem.** `PurchaseOrders.tsx:60-79` kept `page` in state and in the query key with no reset when the filters or the current facility change; the footer is hidden when `total <= limit`.
- **Impact.** On page 2, applying a filter that yields 5 rows shows an empty list with no pager.
- **Change made** (`2fc11c37`): `useEffect(() => setPage(1), [statusFilter, supplierFilter, searchQuery, currentFacility?.id])` in `pages/PurchaseOrders.tsx`, plus a shared `hooks/usePageClamp.ts` that pulls the page back to the last existing page when the total shrinks (never acts while `total` is undefined). Applied to PurchaseOrders, WorkOrders and Maintenance.
- **Tests.** `PurchaseOrders.test.tsx` +2 (filter on page 2 requests page 1; shrinking total clamps back to page 1), `hooks/usePageClamp.test.tsx` 3 tests.
- **Before/after.** Both new page tests failed before; green after.
- **Risk.** Low.
- **Status.** `FIXED & VERIFIED` (`2fc11c37`).

#### FUN-09 - Counter-based PM never produces work orders [V]
- **Problem.** Hours-based due state is used only for notifications (`runningHours.ts:152-215`, `utils/notifications.ts:280-370`); `generatePlannedWorkOrders` is date-only. `checkAndTriggerPM` (`pmTriggerService.ts:546`) is invoked solely by `POST /pm-thresholds/check` (`routes/pmThresholds.ts:251`), with no frontend or mobile caller; `runningHours.ts` never calls it. A threshold fires once (`lastTriggeredAt: null` required) and is never re-armed except by editing `triggerValue`.
- **Impact.** "Every N running hours" PM (a core marine and industrial need) yields only in-app notifications; the second cycle of a threshold never fires. See section 9.
- **Proposed change.** After the reading transaction in `runningHours.ts` call a recurring-capable trigger (`nextMaintenanceHours <= reading` and no open work order for the part), create the work order with the same dedupe key as FUN-02, and advance `nextMaintenanceHours` on approval (already done at `maintenanceService.ts:493-499`). Either add UI for thresholds or remove the routes.
- **Tests.** `routes/pmThresholds.test.ts`, a new running-hours route test.
- **Risk.** Medium to high (new automatic work-order creation).
- **Status.** `IDENTIFIED — NOT FIXED` (product decision).

#### FUN-I18N-04 - Report export hard-codes `tr-TR` and `TRY` [V]
- **Problem.** `services/reporting/reportExporter.ts:78,221,327-338` and `routes/reports.ts` (header date) hard-coded `tr-TR` and `TRY`. The Company model has no locale or currency field (only `PurchaseOrder.currency @default("USD")`).
- **Impact.** Non-Turkish tenants got Turkish dates and Lira amounts in PDF and CSV exports.
- **Change made** (`ab4e1779`, `backend/src/services/reporting/reportExporter.ts`): new `ReportFormatOptions { locale?, currency? }` accepted by `exportToPDF`; default locale `en-US`; with no currency, amounts render as plain 2-decimal numbers with no symbol instead of a wrong `TRY`; invalid locale or currency fall back to the default instead of throwing. CSV has no locale-dependent formatting in this file, so nothing changed there.
- **Behaviour change.** Turkish tenants that relied on `₺1.234,50` and `dd.mm.yyyy` now get `1,234.50` and `mm/dd/yyyy` until a tenant locale and currency exist and are passed.
- **Open (†, per lead-decisions).** `Company` has no such fields; `routes/reports.ts:548` still builds `headerText` with `toLocaleDateString('tr-TR')`, so the header still shows `tr-TR`. Follow-up: add `Company.locale` and `Company.currency`, pass them in `routes/reports.ts`.
- **Tests.** `reportExporter.test.ts` (3 new): neutral default output without `₺` or `TRY`; `de-DE` with `EUR` renders `1.234,50 €`; invalid inputs fall back.
- **Before/after.** 3/3 new tests failed on the pre-fix exporter; 12/12 after.
- **Risk.** Low to medium (visible output change for Turkish tenants).
- **Status.** `IMPLEMENTED — AWAITING VERIFICATION` (partial), per `lead-decisions.md`.

#### INT-01 - Outbound webhooks never fire [V]
- **Problem.** `dispatchWebhook` (`services/webhookService.ts:92`) has no production caller. Admins can create subscriptions, ping and test, but none of the 17 advertised events is emitted.
- **Impact.** The feature advertised in the UI does nothing. See section 9.
- **Proposed change.** Call `dispatchWebhook` after commit in the work-order, maintenance, inventory and certificate services, or remove the feature and its UI. Delivery semantics must be redesigned first (INT-12).
- **Tests.** `services/webhookService.test.ts`.
- **Risk.** Medium to high (new outbound traffic from tenant events).
- **Status.** `IDENTIFIED — NOT FIXED` (product decision).

#### INT-02 - Inbound webhook blocked by CSRF [V]
- **Problem.** `POST /api/v1/integrations/webhook/receive` (`integrations.ts:282`) was not in `CSRF_EXEMPT_ROUTES` (`middleware/csrf.ts:22-42`); a sender with only `X-Neryth-Signature` got 403 "CSRF token missing". The header comment documented wrong paths.
- **Impact.** The inbound integration was unusable for external senders.
- **Change made** (`ab4e1779`, `backend/src/middleware/csrf.ts`, comment in `routes/integrations.ts`): added `'POST /api/integrations/webhook/receive'` and `'POST /api/v1/integrations/webhook/receive'` (exact method and path; the router is mounted at both `/api` and `/api/v1`).
- **Tests.** `csrf.test.ts`: both paths allowed with no cookie; `/webhook/receive/extra`, `/api/v1/integrations/webhook` and `/api/v1/integrations/facilities/f1/integrations` still 403. `integrations.test.ts`: runs `csrfProtection` then the real handler: CSRF passes, then no signature gives 401, wrong signature gives 401, no work order created.
- **Before/after.** 4 tests failed before (2 per file); pass after.
- **Risk.** Low (two exact-path exemptions; HMAC and replay protection still apply).
- **Status.** `FIXED & VERIFIED` (`ab4e1779`).

#### INT-03 - HMAC over a re-serialised body [S]
- **Problem.** `integrations.ts:334-337` signed `JSON.stringify(req.body)` after `sanitizeInput` rewrote the body (`<`/`>`, trims, `../`, keys; `middleware/sanitize.ts:144-175`), so a sender signing its raw bytes validated only when the payload was already canonical.
- **Impact.** Legitimate senders failed signature checks on non-canonical JSON.
- **Change made.** Done by the lead (`lead-decisions.md`): `9ce0ba3f` `backend/src/index.ts` mounts a route-specific `express.json({ limit: JSON_BODY_LIMIT, verify })` on `/api/integrations/webhook/receive` and `/api/v1/integrations/webhook/receive` that keeps `rawBody`; the generic parser then skips the already-parsed body. `ab4e1779` `backend/src/routes/integrations.ts` computes the HMAC over `rawBody`. `sanitizeInput` still mutates `req.body` afterwards, so the signature is verified over the raw bytes and the handler processes the sanitised body.
- **Verification.** A handler-level test passes. **Not exercised end to end over HTTP.** Manual test 18 (section 11) covers it.
- **Observed in source** (read at `routes/integrations.ts:361`): the HMAC input is `rawBody ?? JSON.stringify(req.body)`, so if `rawBody` were ever absent the old re-serialised behaviour applies instead of a rejection. The fix report asked for a rejection when `rawBody` is missing. Whether that path is reachable (the route-specific parser sets `rawBody` for both mount paths) was not tested.
- **Contract change.** Senders must sign the exact bytes they send. Existing senders that signed `JSON.stringify(parsedBody)` keep verifying only if their serialisation is compact. Announce the change.
- **Risk.** Medium (signing contract change).
- **Status.** `IMPLEMENTED — AWAITING VERIFICATION` (`9ce0ba3f`, `ab4e1779`).

#### INT-04 - Inbound `CREATE_WORK_ORDER` not idempotent [S]
- **Problem.** Replay key consumed before processing, so a post-key failure turned the sender's retry into 409 and the work order was lost; work order and mapping were two calls, so a retry duplicated the work order then returned 500; a missing `externalWOId` fell back to `EXT-${Date.now()}`; `timestamp` optional with a 10-minute key TTL; unvalidated `priority` gave a Prisma 500 after key consumption; attribution picked the oldest ADMIN without an `isActive/deletedAt` filter; facility `isActive` unchecked.
- **Impact.** Duplicate or lost work orders on sender retries.
- **Change made** (`ab4e1779`, `backend/src/routes/integrations.ts`): mapping lookup first and return of the existing work order with the same 201 body; work order and mapping in one transaction with number-collision retry; `P2002` on `externalWOId` returns the winner's work order; `externalWOId` coerced to a trimmed string (at most 255); fallback id `EXT-<signature>`; replay key released on failure; invalid priority gives 400. Same change as DB-06 in `03_DATABASE_AUDIT.md` (full test and before/after numbers there).
- **Before/after.** Unit file: 8 failed before, 22/22 after. Real database: 3/3 failed before (`expected 500 to be 201`; concurrent `[500,500,500,201,500,...]`), 3/3 after (8 concurrent deliveries give 8 x 201, one work order, one mapping).
- **Remaining (†).** `timestamp` still optional (a captured body is replayable after the 10-minute TTL but is now idempotent); attribution admin has no `isActive/deletedAt` filter; facility `isActive` unchecked.
- **Risk.** Medium (response semantics of re-delivery changed).
- **Status.** `FIXED & VERIFIED` † (`ab4e1779`).

#### INT-05 - Turnstile verify had no timeout [V]
- **Problem.** `services/turnstileService.ts:79` `fetch` without a signal in tenant login (`routes/auth.ts:262`), registration and admin login. Fails closed, but a slow Cloudflare hung login.
- **Impact.** Login availability depended on an external provider's latency.
- **Change made** (`ab4e1779`, `backend/src/services/turnstileService.ts`): `signal: AbortSignal.timeout(5000)` (no outbound timeout constant exists in the codebase; 5 s chosen). Timeout and network errors land in the existing `catch` and return `{ success: false, reason: 'verification-unavailable' }`, i.e. fail closed through the same path as an invalid token. There is no fail-open switch (the non-production empty-secret bypass is unrelated and unchanged).
- **Tests.** `turnstileService.test.ts`: signal is `AbortSignal.timeout(5000)`; a fetch that settles only on abort resolves to `verification-unavailable`; a network error fails closed.
- **Before/after.** The hung-fetch test ran to the 30 s test timeout on the pre-fix code (the bug itself); 8/8 after.
- **Risk.** Low (login fails after 5 s instead of hanging when Cloudflare is slow).
- **Status.** `FIXED & VERIFIED` (`ab4e1779`).

#### INT-23 - Operational e-mail channel unused [V]
Cross-reference of FUN-05, registered as its own row. SendGrid and SMTP are wired only for invitations, security events, password reset, the procurement outbox and feedback. Proposed change, risk and status follow FUN-05. **Status.** `IDENTIFIED — NOT FIXED` (product decision).

### 7.2 Medium

Each paragraph: **Problem and impact**, **Root cause**, **Proposed change**, **Test**, **Risk** (assessment), **Status** `IDENTIFIED — NOT FIXED` unless stated. No fix was made for any Medium finding in this section.

**FUN-10 [V].** Approving an older or future maintenance record rewinds or jumps the part's schedule and hours. `maintenanceService.ts:482-505` sets `lastMaintenanceDate = performedDate`, `nextMaintenanceDate = performedDate + interval` and `currentRunningHours = record.runningHoursReading` unconditionally; `validators.ts:181-201` has no upper bound on `performedDate` and does not compare the reading with `part.currentRunningHours`, while the live running-hours route enforces a monotonic counter. Effect: approving January after February moves next-due back; a future date or a typo reading (99999) moves the counter, after which the running-hours endpoint refuses lower readings (only `PUT /parts/:id` corrects it). Proposed: in `reviewMaintenanceRecordInTransaction` apply the part update only when `performedDate >= part.lastMaintenanceDate` and the reading is not lower; validate `performedDate <= now + 1 day`. Test: `services/maintenanceService.test.ts`. Risk: medium (changes approval side effects).

**FUN-11 [V].** Deleting an approved maintenance record does not roll back the part's dates and hours; changing a part's interval does not recompute next due. `maintenanceService.ts:617-668` ends with `tx.maintenanceRecord.delete`; `PUT /parts/:id` (`parts.ts:517-545`, `updatePartWithVersion`) writes the interval fields but never recomputes `nextMaintenanceDate/nextMaintenanceHours`; `POST /parts` (`:450-461`) seeds next due as now plus interval with no way to pass real dates. Effect: ghost schedule after delete; enabling running hours on an existing part leaves `nextMaintenanceHours = null` so hour reminders never fire; imported fleets get wrong first due dates. Note: since the audit, tenant users can no longer delete an approved record (DB-03, `IMPLEMENTED — AWAITING VERIFICATION`), which narrows the first half. Proposed: on delete of an APPROVED record recompute part last/next from the latest remaining APPROVED record; recompute next values in `updatePartWithVersion` when interval or hours change. Test: `routes/parts.test.ts`, `services/maintenanceService.test.ts`. Risk: medium.

**FUN-12 [V].** Cancelling or deleting a work order strands consumed materials. `changeWorkOrderStatus` allows `IN_PROGRESS -> CANCELLED` with no material or timer check; `workOrderMaterialService.ts:404-406` then refuses returns for CANCELLED work orders; `DELETE /work-orders/:id` permits any non-COMPLETED status, deletes checklist rows and sets `deletedAt` in two separate non-atomic calls, and returns no stock. Effect: parts consumed on a cancelled or deleted job stay deducted and cannot be returned without reopening (CANCELLED to DRAFT has no UI); a failed second call leaves a work order without its checklist (see DB-20). Proposed: block cancel and delete when material lines exist unless returned (409 `WORK_ORDER_HAS_MATERIALS`) or create return commands automatically; wrap the delete in `db.$transaction`. Test: `routes/workOrders.test.ts`, `workOrderMaterialService` tests. Risk: medium.

**FUN-13 [V].** The server does not restrict who may cancel or start a work order; the UI does. `PATCH /work-orders/:id/status` (`routes/workOrders.ts:544-562`) needs TECHNICIAN and facility access only; `changeWorkOrderStatus` checks neither assignee nor `WORK_ORDER_MANAGE`; the detail page shows Cancel only to `canManage`. `complete` lets any facility technician complete any work order (`lockAuthorizedWorkOrderExecution`, `workOrderService.ts:110-253`, checks facility assignment only). Effect: a technician can cancel a colleague's or manager's work order through the API. Proposed: require `hasPermission('WORK_ORDER_MANAGE')` when `status === 'CANCELLED'` and assignee-or-manager for IN_PROGRESS and complete. Test: `routes/workOrders.test.ts`. Risk: medium (permission change; mobile commands must be checked).

**FUN-14 [V].** Registration: same-e-mail re-registration returns 500; a workspace-code collision returns "check your e-mail" with nothing sent. `registration.ts:214-223` maps only `SUBDOMAIN_TAKEN` and `P2002` to the 202 envelope; `createPendingEvaluation` throws `EVALUATION_ALREADY_CLAIMED` when `emailHash` is already enrolled in another company (`subscriptionLifecycleService.ts:111-128`), which is unmapped and returns 500 `REGISTRATION_FAILED`. Effect: a user whose first attempt expired or was rejected, or who retries with another workspace code, gets an opaque 500; a user who picks a taken code waits for an e-mail that never comes; the 500-versus-202 difference is an oracle for "e-mail already used", contrary to the anti-enumeration design. Proposed: map `EVALUATION_ALREADY_CLAIMED` to the same 202 envelope and add a rate-limited workspace-code availability check keyed to the Turnstile token. Test: `routes/registration.test.ts`. Risk: low to medium.

**FUN-15 [V].** Certificates facility filter and feature gate disagree. `routes/index.ts:218` gates `/certificates` through `facilityResolver` then `checkFacilityFeature('CERTIFICATES')`, resolving the facility from `?facilityId` first, then `X-Facility-ID` (the client adds the header from the current facility). `GET /certificates` then scopes data by `req.query.facilityId` or all assigned facilities; the page's dropdown lists every facility. Effect: selecting a facility whose sector has no CERTIFICATES gives 403 `FEATURE_DISABLED`; "all facilities" while the current facility is non-maritime 403s the whole page although other assigned facilities have certificates; conversely "all" returns rows from facilities where the feature is off. Same pattern for surveys and compliance. Proposed: for list and stats endpoints gate on the facility actually queried and, when none, filter to assigned facilities whose sector enables the feature; hide non-enabled facilities in the dropdown. Test: `routes/certificates.test.ts`, `routes/compliance.facility.test.ts`. Risk: medium (touches feature gating).

**FUN-16 [V].** Facilities list: parts count always 0, deleted systems counted, archived facilities invisible. `routes/facilities.ts:71-86` selects `_count: { systems, assignments, workOrders }` only while `pages/Facilities.tsx:333` renders `facility._count?.parts || 0`; relation counts bypass the tenant extension, so deleted systems are counted; the list is `isActive: true` only (`:60`), so there is no path to see or restore an archived facility. Proposed: add a parts count through `system.parts`, use `_count: { select: { systems: { where: { deletedAt: null } } } }`, accept `?includeInactive=true` for ADMIN. Test: `routes/facilities.test.ts`. Risk: low.

**FUN-17 [V].** Report CSV corrupts negative numbers. `reportExporter.ts:410-416` prefixes an apostrophe to any value matching `^[=+\-@\t\r]` (formula-injection guard), including genuine negative numerics, so `-12.5` exports as text `'-12.5` (all rows and summary cells). Proposed: prefix only when the value is not a finite number. Test: `services/reporting/reportExporter.test.ts`. Risk: low (security guard must still cover text cells).

**FUN-18 [V].** Aggregates and `groupBy` skip the soft-delete filter. `config/tenantPrisma.ts:221-232` adds `companyId` to `aggregate`/`groupBy` but not `deletedAt: null` (unlike `count/findMany/findFirst`); `routes/predictions.ts:297-303,319-326` use `db.workOrder.groupBy` without `deletedAt`. Effect: deleted work orders influence the top-10 failure candidates and technician workload suggestions. Proposed: add the `SOFT_DELETE_MODELS` filter in both handlers (honouring `_includeDeleted`). Test: `config/tenantPrisma.softDelete.test.ts`, `routes/predictions.test.ts`. Risk: medium (shared tenant extension; protected area). Related: DB-20 in `03_DATABASE_AUDIT.md`.

**FUN-19 [V].** Time tracking exists only in the backend. `routes/timeEntries.ts` (571 lines) is mounted at `/time-entries` (`routes/index.ts:164`) with paths already prefixed `/work-orders/...` and `/time-entries/...`, giving `/time-entries/time-entries/active`; no frontend or mobile caller; `WorkOrderTimer.tsx` is imported by no page. `completeWorkOrder` refuses completion while a timer is active (`workOrderService.ts:810-817`) with no UI to stop it. Effect: the labour hours and cost features advertised in the V7.5 audit are unreachable; an API-started timer blocks completion. Proposed: mount at `/` (or rename the inner paths) and wire the timer into `WorkOrderDetail`, or delete the route and component. Test: `routes/timeEntries.test.ts` (none) and `WorkOrderDetail.test.tsx`. Risk: medium. Section 9.

**FUN-20 [V], Potential.** PM and notification day boundaries mix local time and UTC. `parts.ts:451-452` seeds next due with local `setDate`; `maintenanceService.ts:186-190` uses UTC arithmetic; `utils/notifications.ts:5-9` builds `dailyKey` from the server-local date while jobs are scheduled in UTC (`jobQueue.ts:226-263`); the overdue dedupe uses `setHours(0,0,0,0)`; `daysUntilDue` uses `Math.ceil` of the millisecond difference at 06:00 UTC. Effect: low in a UTC container (the key is stable) but off-by-one-day due and overdue labels for non-UTC users (e.g. a due date stored as midnight for a UTC+3 tenant); no per-facility time zone exists. Proposed: store due as date-only (`@db.Date`) or add `Facility.timezone` and compute boundaries from it. Needs runtime proof: run `checkMaintenanceNotifications` with `TZ=Europe/Istanbul` and `TZ=Pacific/Auckland` around midnight (manual test 14). Risk: high (data model).

**FUN-21 [V].** Low-stock alerts reach only company ADMINs and fire only on the crossing. `inventoryService.ts:769-780` and `workOrderMaterialService.ts:582-598` notify `role in (ADMIN, SUPER_ADMIN)` company-wide (not facility-scoped, not MANAGER); they fire only when stock crosses from above to at or below the minimum; there is no stock-out event and no reminder. Effect: managers and storekeepers of a facility never see low stock; admins of other facilities see all. Proposed: notify facility-assigned MANAGER and above for the item's facility. Test: `services/inventoryService.test.ts`. Risk: low.

**FUN-23a [S].** Certificates list silently capped at 50, no pager; the stats card shows the company total (`Certificates.tsx:81`; `certificates.ts:54-55` uses a bare `parseInt`). Proposed: pager and validated `limit`. Risk: low.

**FUN-23b [S].** Maintenance status dropdown counts come from the loaded page of at most 20 rows (`Maintenance.tsx:350-355,391-394`). Proposed: server-side counts. Risk: low.

**FUN-23c [S, certificates re-checked V].** Paginated sorts lack an `id` tie-break: work orders (`workOrders.ts:216-220`), maintenance (`:226`), PO (`purchaseOrderService.ts:222`), certificates (`:142-145`); rows may duplicate or skip across pages (Potential; test by paginating while inserting rows with identical priority and due date, manual test 16). Proposed: add `id` as the last sort key. Risk: low.

**FUN-23d [S], Potential.** Unbounded lists with no pagination or cap: inventory (`inventory.ts:114-132`), material requests (`materialRequestService.ts:96-122`), personnel (`personnel.ts:195-221`), surveys (`surveyService.ts:141-155`), manuals (in-memory facility filter, `manuals.ts:440-459`), suppliers (`suppliers.ts:66-82`). Proposed: `take` and keyset cursor, inventory and ledger first. Risk: low to medium. Related: DB-24.

**FUN-23e [S], Potential.** `limit`, `page` and `status` query values are not validated in certificates and work orders: `limit=abc`, `page=0` or a bad enum gives a Prisma 500 (`certificates.ts:54-55,87-88`, `workOrders.ts:139-142`). Proposed: validate and clamp. Risk: low.

**FUN-NEW-01 (raised by the lead), Potential.** `frontend/src/pages/CertificateCreate.tsx` sets `documentUrl` to `uploads/<file name>` when a file is chosen. Whether the file itself is uploaded and retrievable under that reference was not traced; if not, certificates store a dead reference. Related facts: the backend validator (APP-03, `FIXED & VERIFIED`) accepts the scheme-less `uploads/<name>` form so certificate creation works; the frontend now renders such legacy values as plain text rather than a broken relative link (`2fc11c37`, `safeExternalUrl`). Proposed: trace the upload path from the form to storage (S3 is the production provider) and either upload and link the file or stop storing the reference. Test: manual test 19. Risk: unknown until traced. **Status.** `IDENTIFIED — NOT FIXED` (needs verification).

**FUN-I18N-01 [S, re-checked].** `surveys.selectFacilityHint` carries a literal `{{facility}}` in tr, de, ja, ru, ar but the English string has none; `SurveyCreate.tsx:618` passes no variable, so users read "...bir {{facility}} secin". Verified in `tr.json` and `de.json`. Proposed: remove the placeholder and add a `{{var}}` set-equality check to `__tests__/i18n-parity.test.ts`. Risk: low.

**FUN-I18N-02 [S].** In-app notification title and message are server-written English rendered raw (`NotificationBell.tsx:362-365`; `utils/notifications.ts:243,256,380,393`; `workOrderScheduler.ts:115` uses `toLocaleDateString('en-US')`). Proposed: map type and metadata to `notifications.*` keys client-side. Test: `NotificationBell.test.tsx`. Risk: medium (stored notification contract).

**FUN-I18N-03 [S].** All about 30 e-mail templates are English-only with `<html lang="en">` (`templates/emailTemplates.ts:94`) and `en-US` formatting (`emailService.ts:124,215`); there is no per-user locale column. Proposed: add `User.locale` (schema change, needs approval) and localise security e-mails first. Test: `emailTemplates.security.test.ts`. Risk: medium.

**FUN-I18N-05 [S].** Number, date and currency formatting bypasses `lib/format.ts` and `dateLocale.ts`: hard `en-US` (`StatCard.tsx:42`, `ui/card.tsx:209`), hard `$` (`WorkOrderTimer.tsx`, `PredictiveWidgets.tsx:160`, `PurchaseOrderCreate.tsx:386,416` although the PO has `currency`), no-argument `toLocale*String` (`WorkOrderCreateModal.tsx:343`, `Settings.tsx:925,962`, `Reports.tsx:243`, `Compliance.tsx:287`), date-fns `format` without a locale (`MyAccount.tsx:310`, `FacilityDetail.tsx:597`, `ComplianceDetail.tsx:554`). Proposed: route through `formatNumber/formatCurrency/formatDateTime`. Test: `lib/format.test.ts`. Risk: low.

**FUN-I18N-06 [S].** Turkish "survey" is `Anket` (questionnaire) in `nav.surveys`, `surveys.create`, `surveys.surveyType`, `surveys.deleteTitle` and `Sorvey` in `surveys.title` and `surveys.type`. Proposed: pick one maritime term. Risk: low (owner's language decision).

**FUN-I18N-10 [S].** Backend error text is replaced by `errors.<CODE>` or a generic message for non-English UI (`services/client.ts:286`); only 38 `errors.*` codes exist against about 362 backend `code:` literals; `{error: 'string'}` shaped errors (`workOrders.ts:86-95`) pass through in English; `WorkOrderDetail.tsx:98,112,122,152` read `error.response.data.error.message`, a string on many routes. Proposed: add the missing codes and normalise the error shape to the CLAUDE.md contract. Risk: medium (error contract).

**INT-06 [S].** The Zapier base URL default is `https://api.neryth.io/api/external` (`zapier-integration/authentication.js:43`) but Caddy serves only `app.`, `www.` and `*.APP_DOMAIN` (neryth.com); the README lists triggers and actions `index.js` does not register. Effect: the connector's default points to a host that does not exist (no DNS record for an `api.` host on the production domain either). Proposed: default to `https://app.neryth.com/api/external` and fix the README. Risk: low.

**INT-07 [S].** The SQL-injection heuristic rejects normal text: `;\s*(DROP|DELETE|INSERT|UPDATE|ALTER|CREATE|EXEC)` and `ALTER TABLE` in any JSON body return 400 (`middleware/sanitize.ts:50-56,205-219`); a work-order description "Replace seal; update logbook" fails; XSS stripping rewrites stored `<` and `>`. Proposed: skip the heuristic on `/api/external` and the receive route. Test: `middleware/sanitize.test.ts`. Risk: medium (security heuristic; the parameterised-query layer is the real defence).

**INT-08 [S].** The Zapier idempotency-key field accepts 1 to 200 characters of anything (`actions.js:20`), the backend only `[A-Za-z0-9._:-]` (`externalApi.ts:56-61`): a misleading `IDEMPOTENCY_KEY_REQUIRED` 400; a user-typed static key collapses all runs. Proposed: hash the key in the connector. Risk: low.

**INT-09 [S].** Logged `Error` objects serialise to `{}`: redaction walks `Object.entries` (`config/logger.ts:46-69`) and `Object.entries(new Error())` is empty, so every `logger.error('...', { error })` (e.g. `jobQueue.ts:61`, `webhooks.ts:179`, `externalApi.ts:272`) loses message and stack; provider failures are invisible. Proposed: handle `instanceof Error` in `redactValue`. Test: `config/logger.test.ts`. Risk: low.

**INT-10 [S].** Ollama embeddings are broken: `aiProviderService.ts:892,901` build embeddings with the LLM class `Ollama` cast to `Embeddings` (no `embedQuery`/`embedDocuments`); `config/aiConfig.ts:291-300` allows anthropic or ollama without an OpenAI key. Proposed: use `OllamaEmbeddings`. Risk: low (inactive default: production runs `AI_PROVIDER=openai`).

**INT-11 [S], Potential.** The Redis replay check can hang: `queues/index.ts:9-10` sets `maxRetriesPerRequest: null`; `integrations.ts:44-51` awaits `redis.set` inside a try that handles only rejection. Test: start the API, `docker pause` Redis, POST a signed receive (manual test 11). Proposed: command timeout or `Promise.race` with an in-memory fallback. Risk: low.

**INT-12 [S], Design gap.** Outbound delivery semantics (matter once INT-01 is fixed): `failCount` per attempt not per delivery and non-atomic (`webhookService.ts:129-153`); 5 s, 30 s, 120 s retry window; the dead-letter queue has no consumer (pg-boss expires it after 14 days); `deliveryIdentity` collides for repeated `*.updated`; retries reuse the delivery id with a new timestamp; `decryptSecret` outside the try (`:169`); `retryLimit: 0`; the enqueue is not transactional and is silently dropped when pg-boss is null (`jobQueue.ts:280-283`); a single AES key with no rotation. Proposed: redesign before enabling. Risk: high if enabled as is.

**INT-13 [S].** Webhook CRUD: the creation ping carries no signature, timestamp or id (`webhooks.ts:129-139`); `PUT` uses `validatePublicUrl`, which allows `http:`, while delivery requires https (`:212`, `safeOutboundRequest.ts:57`), so an http subscription is accepted, every event dead-letters and the subscription auto-disables; no secret rotation. Proposed: validate https on PUT; add rotation. Risk: low.

**INT-14 [S], Potential.** One bad event rejects a whole SendGrid batch: `sendgridEventWebhookService.ts:128-137,174-175` throw on unmapped types or an odd `smtp-id`; the route returns 400 for up to 100 events (`routes/sendgridEventWebhook.ts:80-91`). Test: POST a signed batch of one `open` and one bounce event. Proposed: skip and count unknown events, answer 204. Risk: low.

**INT-15 [S], Design gap.** Silent degradation: pg-boss init failure is swallowed (`jobQueue.ts:86-96`) and disables the webhook worker, work-order generation, notification drain, subscription lifecycle and the SendGrid sender; `/health/ready` checks only the database and Redis revocation (`coreReadiness.ts:19-26`) and Docker uses `/health/live`; `CUTOVER_WRITE_MODE` defaults to `blocked` in production (`config/cutover.ts:6-8`, shipped in `.env.production.example:17`), in which case `initJobQueue` is skipped and every POST (including provider callbacks) returns 503, signalled only by a warning log. Production host check: `CUTOVER_WRITE_MODE=enabled` on the production host (`live-infra.md`), so the blocked default affects only a fresh install from the example file. Proposed: include pg-boss in readiness; fail boot or alert when blocked in production. Test: manual test 13. Risk: medium.

---

## 8. Low findings not fixed

| ID | Evidence | Smallest fix | Status |
|---|---|---|---|
| FUN-22 [V] | `WorkOrderDetail.tsx:342-351`: DRAFT button labelled "Start" only moves to OPEN; OPEN button labelled "Continue" moves to IN_PROGRESS. Transitions `CANCELLED->DRAFT` and `IN_PROGRESS->OPEN` (`workOrderService.ts:342-348`) have no button; no REOPEN from COMPLETED exists | Relabel (Open / Start); add restore and pause actions or drop the unused transitions. Test `pages/WorkOrderDetail.test.tsx` | IDENTIFIED — NOT FIXED |
| FUN-23f [S] | WO stat cards versus list scope differ for non-admins (inactive-facility assignments, OPEN+ON_HOLD versus OPEN filter); a stats error blanks the list (`workOrders.ts:162-173` vs `:784-806`; `WorkOrders.tsx:149-162`) | Align stat and list scopes; isolate the stats error | IDENTIFIED — NOT FIXED |
| FUN-23g [S] | No list keeps filters or page in the URL; no search debounce; Personnel placeholder promises e-mail search but filters `name` only (`SearchInput.tsx`, `Personnel.tsx:214-218`) | URL-synced filters; debounce; fix the placeholder | IDENTIFIED — NOT FIXED |
| FUN-23h [S] | Admin tenant selector shows at most 100 tenants, no next page (`AdminScopeSelector.tsx:12`, `admin.ts:134`) | Add paging or search | IDENTIFIED — NOT FIXED |
| FUN-23i [S] | Dead `limit: 500` parameter sent to inventory, backend ignores it (`MaterialRequests.tsx:91`) | Remove the parameter | IDENTIFIED — NOT FIXED |
| FUN-24 [V] | `ON_HOLD` status unreachable (`workOrderService.ts:342`); `GET /facilities` hides archived; 30 s dashboard cache is per process (`config/cache.ts`), so two API replicas show different KPIs for up to 30 s (Potential). The Kanban keeps its `ON_HOLD` column (`fix-frontend.md`) | Implement the ON_HOLD transition or drop the status; shared cache before a second replica | IDENTIFIED — NOT FIXED |
| FUN-I18N-07 [S] | `tr.json`: `auth.exitImpersonation` "Taklit Cik" (should be "Taklitten Cik"), `status.CANCELLED` "Iptal" equals the Cancel button (vs `workOrders.cancelled` "Iptal Edildi"), `workOrders.waitingSince` "Bekleme suresi" (a duration, not "since"), `common.resetToDefault` "Varsayilan Sifirla", Sifre (64 times) versus Parola (8 times), inventory mixes Ogeler/Malzeme/Kayit, `dashboard.slaBreachRisk` "SLA Risk" drops "breach", `status.DUE_SOON` versus `UPCOMING` near-identical, `workOrders.applyBom` leaves "BOM". CMMS terms and formal register are otherwise correct | Edit `tr.json` | IDENTIFIED — NOT FIXED |
| FUN-I18N-08 [S] | ru and ar plural categories missing (3 plural pairs versus 62 `{{count}}` strings); `personnel.capacity.available` shows the singular for 2 to 99 in Arabic | Add `_few/_many` (ru), `_zero/_two/_few/_many` (ar) | IDENTIFIED — NOT FIXED |
| FUN-I18N-09 [S] | About 20 hard-coded English toasts in `PhotoUploader.tsx:63-117`, `WorkOrderCreateModal.tsx:271`, `BrandingSettings.tsx`, `ApiIntegrationsSettings.tsx` | Use `t()` | IDENTIFIED — NOT FIXED |
| FUN-I18N-11 [S] | RTL: 335 physical `ml-/pl-/left-/text-left` versus 66 logical classes; `SearchInput.tsx:14-23` icon overlaps text in Arabic | Logical classes; test `__tests__/rtl-core-flows.test.tsx` | IDENTIFIED — NOT FIXED |
| INT-16 [S] | AI credentials checked lazily (`aiConfig.ts:151-155`; `.env.production.example:33-34` empty key boots); `SMTP_HOST` enforced only by Compose `:?`, otherwise `jsonTransport` reports "accepted" while sending nothing (`config/email.ts:171,451`); invitation transport profile can leave invitations deferred forever (`tenantAccessInvitationDelivery.ts:741-755`) | Validate in `validateConfig` for production | IDENTIFIED — NOT FIXED |
| INT-17 [S] | `S3Client` has no timeouts (`storageService.ts:146-154`); Caddy CSP has no bucket host (`Caddyfile:369`), so presigned browser access would be blocked. The functional audit called S3 "inactive today"; the production host runs `STORAGE_PROVIDER=s3` (`live-infra.md`), so the missing timeouts are active in production; whether browsers fetch presigned URLs directly was not checked | Set `requestHandler` timeouts; extend CSP if direct bucket access is used | IDENTIFIED — NOT FIXED |
| INT-18 [S] | `initSentry()` runs after express and route imports (`index.ts:47`); `sentryRequestHandler` is a no-op (`config/sentry.ts:96-100`); `ignoreErrors: 'Unexpected token'` drops real errors; a missing DSN only warns in production (`config/index.ts:218`) | Init first; remove the ignore | IDENTIFIED — NOT FIXED |
| INT-19 [S] | API-key limiter is per process, fixed 1 h window, always `Retry-After: 3600` (`middleware/apiKeyAuth.ts:40-83,173`); `generalLimiter` keyed `global:<ip>` 500 per 15 min (`index.ts:195-199`), so shared Zapier egress IPs share a bucket | Use a Redis store | IDENTIFIED — NOT FIXED |
| INT-20 [S] | Push is fire-and-forget: `RETRYABLE/REJECTED` dropped (`mobileDeliveryNotifier.ts:103-117`); readiness needs both APNs and FCM (`mobilePushConfig.ts:182`) though one suffices; push-token encryption key is `JWT_SECRET` (`:82`), so rotating it orphans tokens | Persist retry; separate key | IDENTIFIED — NOT FIXED |
| INT-21 [S] | SSE and Socket.IO are in-process with no Redis adapter (`notificationStream.ts:13`, `socket/socketServer.ts`): single replica only; the dashboard cache is also per process | Add the adapter before scaling | IDENTIFIED — NOT FIXED |
| INT-22 [S] | API and webhook-created work orders insert directly, skipping snapshot columns that `createWorkOrder` fills (`externalApi.ts:246`, `integrations.ts:415` versus `workOrderService.ts:409-452`); `dashboard.ts:532` then shows "Unknown"; `services/ai/ollamaService.ts` is dead with a no-timeout fetch; `utils/emailVerifier.ts` `dns.resolveMx` has no timeout | Call `createWorkOrder` | IDENTIFIED — NOT FIXED |

---

## 9. Not wired / product decisions

These modules exist in code and appear in the product, but do not function end to end. All are on the backlog as product decisions (`lead-decisions.md`) or are the same kind of gap. What follows is what a customer gets today, without softening. Check marketing, sales material and docs against this section before anyone relies on them.

### SLA (FUN-01)
- **Gets today.** A screen to define SLA configurations per facility, stored in the database.
- **Does not get.** No work order is ever attached to an SLA: no response or resolution deadline on any work order, `/sla/breaches` is always empty, the dashboard SLA count is 0, SLA reports are empty. Response and resolution timestamps are never written and escalation never runs, so there is no SLA warning or breach notification of any kind. A work order can be attached only through the API (`POST /sla/attach`, no UI); by the code as read, an attached SLA would then count as breached once its resolution deadline passes, even if the work order was completed on time, because nothing sets the resolution timestamp. Treat the "universal SLA module" as not delivered.

### Certificate and survey expiry reminders (FUN-04)
- **Gets today.** Certificates and surveys can be recorded with expiry dates; the dashboard and fleet views use live expiry dates.
- **Does not get.** No reminder before expiry (no 90/60/30/7-day notice), no automatic status change when a certificate lapses: the stored status stays ACTIVE in the list, in the Expired filter and in the stats until an admin clicks "Check expiry". The list and the dashboard can therefore disagree. Survey `OVERDUE` and `DUE_SOON` states are never written. For a maritime customer, nothing in the product warns that a class or statutory certificate is about to lapse or has lapsed.

### Operational e-mail and notification preferences (FUN-05, INT-23)
- **Gets today.** In-app notifications (bell and live stream) and mobile push for field events. E-mail only for invitations, address verification, password reset, security events, procurement notifications and feedback.
- **Does not get.** No e-mail for an assigned or overdue work order, SLA warning, certificate expiring, low stock, maintenance overdue, running hours due or survey due: 24 of the 25 e-mail senders are never called. The notification-preferences API exists but there is no screen for it and it is ignored everywhere except procurement, so a user cannot choose or switch off anything. Notification texts are English server-side strings regardless of the user's language (FUN-I18N-02); the e-mail templates are English only (FUN-I18N-03).

### Running-hours maintenance creating work orders (FUN-09)
- **Gets today.** Running hours can be entered (monotonic counter) and the part shows an hours-based due state; admins get in-app notifications when hours are due.
- **Does not get.** No work order is created when hours are due. The "every N running hours" maintenance that marine and industrial customers expect yields a notification only. The PM-threshold feature (counter-based triggers) has no screen, is called by nothing, and a threshold fires once and never re-arms. Date-based planned maintenance does generate work orders (fixed in this audit).

### Outbound webhooks (INT-01, INT-12, INT-13)
- **Gets today.** A settings screen to create webhook subscriptions, send a ping and a test; the 17 event types are listed.
- **Does not get.** No event is ever delivered; `dispatchWebhook` has no caller. Customers who subscribe will receive nothing. If the feature were switched on as it stands, the delivery semantics (failure counting, dead-letter handling, identity collisions, http subscriptions that auto-disable) are not production grade (INT-12, INT-13).

### Billing provider
- **Gets today.** Plans, limits and quotas enforced in the application; plans are set by a platform admin. Self-registration produces a 30-day evaluation (2 users, 1 facility) that a platform admin approves after e-mail verification.
- **Does not get.** No payment provider is wired: no checkout, no invoices, no payment webhooks, no automatic upgrade or downgrade, no dunning. The Paddle code is a readiness evaluator only. Every paid plan change is a manual platform-admin action.

### Also in the same state (found in the same pass)
- **Time tracking (FUN-19).** Backend only. An API-started timer blocks completion of the work order and nothing in the UI can stop it.
- **God dashboard.** `god-dashboard/` is built in CI and deployed nowhere; `admin.neryth.com` is served by the main SPA bundle. Decision pending: adopt or delete.
- **Zapier connector (INT-06).** Its default base URL points to a host that does not exist; customers must override it.
- **Mobile.** Offline conflict behaviour has no runtime proof (manual test 15).

---

## 10. Open owner choices and unverified items

1. **CANCELLED planned work orders (FUN-02).** A cancelled planned work order is not regenerated for the same due cycle; a soft-deleted one is. Effect: after a cancellation the part still shows as overdue in the maintenance notifications and no replacement work order appears until the cycle advances. The opposite choice (regenerate a cancelled one) is a one-line change in the `OR` in `generatePlannedWorkOrders`, and would bring back the "cancelled order returns the next day" behaviour. Owner decides.
2. **REJECTED maintenance record (FUN-02 follow-up).** A rejection leaves the part due, and the COMPLETED work order for that date blocks regeneration, so the work must be redone by hand. Product decision needed.
3. **One planned work order per part and due date (unique index).** Needs a decision because it also forbids a user creating a second PLANNED work order for the same part and date (SQL in `03_DATABASE_AUDIT.md` section 9, item 11).
4. **FUN-NEW-01.** Needs verification (manual test 19) before any decision.
5. **`ON_HOLD` (FUN-24, FUN-07).** The Kanban keeps an empty `ON_HOLD` column because no code path sets the status. Implement the transition or drop the status.
6. **Signing contract change (INT-03).** Existing webhook senders must be told that the signature covers the exact bytes sent. Not yet exercised over HTTP.
7. **Tenant locale and currency (FUN-I18N-04).** Add `Company.locale` and `Company.currency` and pass them in `routes/reports.ts`; until then exports are neutral `en-US` without currency symbols.
8. **Cap of 100 per Kanban column (FUN-07).** Needs a backend change to lift.

---

## 11. Manual test script (needs a running stack)

Preconditions: a staging stack (never production), a seeded tenant with one maritime facility (CERTIFICATES, SURVEYS, FLEET on) and one manufacturing facility, an ADMIN, a MANAGER (rank `canApprove`) and two TECHNICIANs, Redis and pg-boss up. Items 1 to 17 come from `functional.md`; the "Expected before the fixes" column is the audit's original expectation; "Expected now" applies the fixes on the audit branch (unchanged where the finding is open). Items 18 to 21 were added by this report for fixes that await verification.

| # | Finding | Steps | Expected before the fixes | Expected now |
|---|---|---|---|---|
| 1 | FUN-02, FUN-03 | Create a part with `maintenanceIntervalDays=7`, `warningDaysBefore=7`. Run `generatePlannedWorkOrders` (via `docker exec ... node -e` or by restarting the API). Run again. Complete the work order leaving the maintenance record PENDING and run. Delete the generated work order in the UI and run. Deactivate the facility and run. Run two generators in parallel | Defects: a second work order after completion; never regenerates after delete; a new work order on the deactivated facility; parallel runs duplicate | One work order per due cycle; unchanged after completion without approval; a soft-deleted work order is regenerated; none for an inactive facility; parallel runs give one. A CANCELLED work order for the same cycle is not regenerated (section 10) |
| 2 | FUN-01 | Create an SLA config on a facility, create 3 work orders (no attach UI), open `/sla` and `GET /sla/breaches`; complete one work order and query the SLA performance report | Empty forever; no `metSLA` | Unchanged |
| 3 | FUN-04 | Insert a certificate with `expiryDate = yesterday` via the API; list with `status=EXPIRED`; confirm there is no `CERTIFICATE_*` notification after a day | Missing until `POST /certificates/check-expiry` | Unchanged |
| 4 | FUN-05 | Assign a work order, let one go overdue, drop stock below minimum; inspect the SendGrid sandbox or MailHog and the `notification` rows; toggle preferences through the API | No e-mails, in-app rows only, preferences without effect | Unchanged |
| 5 | FUN-10, FUN-11, DB-03 | Create two records for one part (Jan 10, Feb 1); approve Feb first, then Jan; enter `runningHoursReading=99999` and approve; delete an APPROVED record as ADMIN | `nextMaintenanceDate` rewinds; counter jumps; delete succeeds, part dates unchanged | Rewind and jump unchanged. Deleting an APPROVED record as a tenant ADMIN is now refused with 403 (a tenant SUPER_ADMIN cannot be created through tenant APIs) |
| 6 | FUN-12, FUN-13 | Consume material on an IN_PROGRESS work order; cancel it as a TECHNICIAN with `curl PATCH /work-orders/:id/status`; try to return material | Cancel succeeds despite the UI hiding it; return gives 409 | Unchanged |
| 7 | FUN-07, FUN-08 | Seed 45 work orders; open the Kanban; create a DRAFT; on the PO list go to page 2 and type a search with 3 hits | Counts at most 20; DRAFT not visible; empty page 2 | Column headers show true totals; DRAFT column present; "Showing N of M" only for a column over 100; the PO search returns to page 1 |
| 8 | FUN-14 | Register twice with the same e-mail and different workspace codes; register with a taken workspace code | 500; 202 and no e-mail | Unchanged |
| 9 | FUN-15 | With the current facility = manufacturing, open Certificates with "all facilities"; with the current facility = maritime, choose the manufacturing facility in the filter | 403 or wrong rows | Unchanged |
| 10 | INT-02, INT-03, INT-04 | From a shell, sign a body with HMAC and POST to `/api/v1/integrations/webhook/receive` without cookies; send a body containing `<b>` or `;update`; resend the same body after forcing a 500 | 403 CSRF; signature mismatch or 400; 409 on resend | No CSRF 403 on either mount path; signature checked over the raw bytes; resending the same external id returns the same work order with 201; invalid priority gives 400. A body containing `; update` text still gets 400 from the sanitiser (INT-07 is open) |
| 11 | INT-05, INT-11 | Block `challenges.cloudflare.com` with the sandbox proxy and POST login; `docker pause redis` then POST a signed webhook | Login hangs; webhook hangs | Login fails closed after about 5 s (`verification-unavailable`). The Redis hang is unchanged |
| 12 | INT-14 | POST a correctly signed SendGrid batch with `[open event, bounce event]` | 400 for the whole batch | Unchanged |
| 13 | INT-15 | Boot with the shipped `.env.production.example`; confirm `CUTOVER_WRITE_MODE=blocked`, 503 on POST, pg-boss not started | As stated | Unchanged (production itself runs `enabled`) |
| 14 | FUN-20 | Run `checkMaintenanceNotifications` with `TZ=Europe/Istanbul` and `TZ=Pacific/Auckland` around local midnight and across a DST switch; compare `daysUntilDue` with the facility's calendar day | Off-by-one-day labels | Unchanged |
| 15 | Mobile | Queue a work-order completion offline on the mobile app, complete the same work order on the web, reconnect; double-submit with the same idempotency key | Conflict surfaced, no duplicate maintenance record | Unchanged; no runtime proof exists yet |
| 16 | FUN-23 | With 120 certificates check the page shows 50 and the stats show 120; call `GET /certificates?limit=abc`; paginate work orders while inserting rows with identical priority and due date | Cap 50; 500; duplicates or skips | Unchanged |
| 17 | i18n, FUN-I18N-04 | Switch to tr, de, ar and open Surveys > New (placeholder text), a report PDF/CSV with a USD tenant, an assigned-work-order notification | Literal `{{facility}}`; Turkish formatting and Lira; English notification | Placeholder and notification unchanged; report export is neutral `en-US` without a currency symbol, the header date is still `tr-TR` |
| 18 | INT-03 (added) | Sign the exact bytes of a JSON body with extra whitespace and non-canonical key order; POST to both `/api/integrations/webhook/receive` and `/api/v1/integrations/webhook/receive` without cookies; then change one byte | n/a (fix awaiting verification) | 2xx with the right signature; 401 after changing one byte. Confirm sender documentation states the new signing contract |
| 19 | FUN-NEW-01 (added) | In `CertificateCreate` choose a file and save; look in object storage for the file; try to open the certificate's `documentUrl` | n/a | Either a retrievable file or a dead reference. The detail page now shows a scheme-less `uploads/...` value as plain text |
| 20 | DB-01 (added) | Change status, assign, complete and approve a work order; query `work_order_audit` | n/a | One row per action with actor and old/new values. Soft-deleting a work order and changing status from the mobile app write none (known gap) |
| 21 | FUN-03 residual (added) | Deactivate the assigned technician of a part and run the generator | n/a | An unassigned DRAFT work order is created. A user who is active but not assigned to the facility is still accepted as assignee (known gap) |

---

## 12. Reconciliation notes (contradictions between inputs and how they were resolved)

1. **INT-03.** `fix-functional-db.md`: "NOT FIXED: raw body is not available". `lead-decisions.md`: implemented by the lead (`index.ts` raw body, HMAC over raw bytes). The lead wins: `IMPLEMENTED — AWAITING VERIFICATION`, commits `9ce0ba3f` and `ab4e1779`. The read of the source shows a fallback to the re-serialised body when `rawBody` is missing, which the fix report said should be a rejection.
2. **FUN-I18N-04.** The fix report says "PARTIALLY FIXED" and records a failed-before and passed-after result for the exporter; the lead's override is `IMPLEMENTED — AWAITING VERIFICATION (partial)`. The lead wins.
3. **FUN-07.** `fix-frontend.md` says `FIXED & VERIFIED`; the lead adds "up to the server cap" (100 per column). Recorded with †.
4. **FUN-02 and the CANCELLED case.** `functional.md` listed regeneration of a CANCELLED planned work order as part of the defect; the fixer decided it is not regenerated for the same cycle. Kept as the fixed behaviour and raised as an open owner choice (section 10), as the lead directs.
5. **Counts.** `functional.md` counted 15 High, 33 Medium, 17 Low (65, INT-23 excluded). This register counts INT-23 as a row and adds FUN-NEW-01: 16 High, 34 Medium, 17 Low (67).
6. **INT-17 versus the host.** `functional.md` called S3 "inactive today"; `live-infra.md` verified `STORAGE_PROVIDER=s3` in production. The host fact wins; the finding is recorded as active.
7. **INT-15 versus the host.** The shipped example env defaults `CUTOVER_WRITE_MODE=blocked`; the production host runs `enabled`. Both facts are recorded in the INT-15 block.
8. **Database-side overlaps.** FUN-02 and FUN-03 overlap DB-11 and DB-12; INT-04 equals DB-06; FUN-12 and DB-20 share the non-atomic work-order delete; FUN-11 relates to DB-03. Statuses are assigned in each document by the evidence in that finding's own block; where a database counterpart is downgraded (DB-11 is `IMPLEMENTED — AWAITING VERIFICATION`, DB-12 `FIXED & VERIFIED`), the functional block states what was verified.
9. **`fix-frontend.md` build numbers** (JS total 3,212 KB) differ from the build log used in `05_PERFORMANCE_REPORT.md`; not relevant to functional status.
10. **Test numbers.** `fix-frontend.md`: 172 files, 2,934 passed, 1 skipped (baseline 166 files, 2,871 passed). The same numbers appear in the post-fix log. Backend: lead-run 6,980 passed, 0 failed tests, 160 skipped; opt-in Postgres suites 187 passed and 1 expected failure.

---

## Post-review addendum

The independent functional review of the fix commits found no Critical or High defect, 6 Medium and 5 Low. REV-F-01, 02, 04, 05, 06 and 07 were fixed in commits `9cc84479` and `13afea91`; REV-F-03, 09 and 11 are in the backlog. Findings, responses and statuses are in [12_POST_REVIEW_ADDENDUM.md](12_POST_REVIEW_ADDENDUM.md), which supersedes this document where they differ (notably: the planned-maintenance dedupe rule no longer uses dates, and the report exporter defaults are back to `tr-TR`/TRY).
