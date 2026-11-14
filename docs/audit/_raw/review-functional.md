# Independent correctness review: ab4e1779, 2fc11c37, 8bd9ec41

Reviewer scope: defects in the changes only. READ-ONLY review.
Limits: the test Postgres (127.0.0.1:55432) was down and Docker was not reachable, so no DB-backed test was run. Backend findings are CONFIRMED BY READING unless stated. Landing output was checked with throwaway scripts under $TMPDIR (read-only on the repo). No finding at High or Critical.

## Findings (by severity)

### REV-F-01 Medium. Rejected maintenance record leaves the cycle with no work order, forever
- Commit ab4e1779. `backend/src/utils/workOrderScheduler.ts:134-142` (dedupe `OR`: `type:'PLANNED', scheduledDate: part.nextMaintenanceDate`, any status) with `backend/src/services/maintenanceService.ts:541-560` (REJECTED branch).
- Wrong: the second dedupe arm matches COMPLETED/CANCELLED planned orders of any status for the current due date. A REJECTED review leaves the WO COMPLETED (`VALID_TRANSITIONS['COMPLETED'] = []`) and sets `nextMaintenanceDate = lastMaintenanceDate + interval`, which is the same date as before (or untouched when `lastMaintenanceDate` is null).
- Scenario: PM WO for part P, due D1, is completed, the record is REJECTED (work not accepted). P is still overdue and the notifications keep firing, but the generator finds the COMPLETED PLANNED WO with `scheduledDate = D1` and never creates a replacement. Before the change a new order appeared on the next run. A manual WO or a date edit is the only way out; nothing tells the user.
- Smallest fix: on REJECTED, change the part's `nextMaintenanceDate` so the cycle key changes. Or exclude from the dedupe arm planned orders whose `maintenanceRecord.status = 'REJECTED'`. Add a test for complete -> reject -> next run.

### REV-F-02 Medium. Rescheduling a planned WO before completion produces a duplicate while approval is pending
- Commit ab4e1779. `workOrderScheduler.ts:134-142` plus `workOrderService.ts` `updateWorkOrder` (`scheduledDate` is editable, `~:548`).
- Wrong: the "cycle already generated" key is `scheduledDate == part.nextMaintenanceDate` on the WO row, but users can edit that column.
- Scenario: auto-WO has `scheduledDate = D1`. The planner moves it to D1+3, the tech completes it, and the record awaits approval (part date still D1). The order is COMPLETED, so the open-status arm misses it. `scheduledDate` (D1+3) differs from D1, so the second arm misses it too. The next cron run creates a second WO for the same cycle. The same applies if `type` or `partId` is edited.
- Smallest fix: key on something the user cannot edit, for example a `generatedForDate` column or `maintenanceRecord`-linked WO per part. Cheaper: also treat "any COMPLETED WO whose maintenanceRecord is PENDING for this part" as generated.

### REV-F-03 Medium. WorkOrderAudit (DB-01) still bypassed on several status-changing paths
- Commit ab4e1779. Not audited:
  - `backend/src/services/mobileSyncProcessor.ts:281` (`applyWorkOrderTransition`, OPEN<->IN_PROGRESS) and `:334` (`applyCompletion`, creates the PENDING record and sets COMPLETED).
  - `backend/src/routes/workOrders.ts:803` (soft delete).
  - Creation: `workOrderScheduler.ts:147`, `routes/integrations.ts:481`, `routes/externalApi.ts:246`, `pmTriggerService.ts:518`, `mobileFieldOperationsService.ts:607`, `createWorkOrder`.
  - Mobile DEFER/RESUME (`mobileFieldOperationsService.ts:1049`) change wait reason, not status, so they are fine.
- Wrong: the commit message says status, assignment, completion and approval changes are audited. Any WO started or completed from the mobile app has no STATUS_CHANGE row, while the web path does. The history of one WO is therefore incomplete depending on the client. Only the approval row exists for mobile completions.
- The audit insert cannot newly fail a transition: `changedById` is nullable with `SetNull`, the actor exists, and the enum is a free `String`.
- Smallest fix: call the same `recordWorkOrderAudit` (export it) inside the two mobile processor transactions. Optionally add a `CREATE` row on the creation paths.

### REV-F-04 Medium. Report exporter now gives every tenant en-US numbers/dates, and the PDF mixes two locales
- Commit ab4e1779. `backend/src/services/reporting/reportExporter.ts:8-37, 103-111, 353-372`; sole caller `backend/src/routes/reports.ts:547-550` passes no locale or currency.
- What an end user sees: PDF cost tables went from `₺1.234,50` to `1,234.50` (no symbol). Integer metrics went from `12.345` to `12,345`. The "last failure" dates went from `14.11.2026` to `11/14/2026`. The `headerText` built in `reports.ts:548` still uses `toLocaleDateString('tr-TR')`, so one PDF shows a `14.11.2026` header over `11/14/2026` body dates. Turkish tenants are the only current market. CSV and JSON are unchanged.
- Smallest fix: until Company gets locale/currency, default to `tr-TR`. Better: derive the locale from the requesting user's language and pass it from `reports.ts`. Drop the hard-coded `tr-TR` in `reports.ts` either way.

### REV-F-05 Medium. Approved-record delete is now impossible for tenant ADMINs, but the UI still offers it
- Commit ab4e1779. `maintenanceService.ts:683-685`, `frontend/src/pages/Maintenance.tsx:516-522`.
- Registration creates the tenant owner as ADMIN (`routes/registration.ts:196`). Before, ADMIN could delete approved records (the doc said "unless ADMIN"). Now only `UserRole.SUPER_ADMIN` can.
- Scenario: an admin approves a record by mistake. The trash icon is shown for every record (no status check), the confirm dialog appears, and the API answers 403 "Cannot delete approved record". There is no un-approve, so an erroneous approved record can never be corrected inside a tenant.
- Not a break for the mobile app (it has no delete). Rejecting is unaffected (review path).
- Smallest fix: hide the delete button for APPROVED records unless `role === 'SUPER_ADMIN'`, and decide whether ADMIN needs a documented correction path. Surface the 403 text in the toast.

### REV-F-06 Medium. Kanban shows "No work orders" when a column request fails; CANCELLED filter shows an empty board
- Commit 2fc11c37. `frontend/src/pages/WorkOrders.tsx:171-185, 192`.
- The board is one `useQuery` over `Promise.all` of five requests. If any one rejects (rate limit, 5xx), the whole query errors, `boardData` is undefined, and `boardIsEmpty` is true. The page renders the EmptyState "no work orders", which is wrong and hides the error. There is no `isError` branch (the list path has the same gap, but there one failure affects one page, not a board).
- With `statusFilter = CANCELLED` (not a board column) every column returns `{items: [], total: 0}`, so the board says there are no work orders while list view shows some.
- Also: the list query (list page + stats) is not `enabled`-gated by view, so kanban mounts fire 1 + 1 + 5 requests, the first two unused. Up to 500 rows with checklists per mount for large tenants.
- Smallest fix: render an error state on `isError`, use `Promise.allSettled` per column, set `enabled: viewMode === 'list'` on the list query (keeping the stats call), and hide or disable board mode when the status filter is not a board column.

### REV-F-07 Low. "Cancelling is final" copy contradicts the API
- Commit 2fc11c37. `i18n/locales/*.json` `workOrders.cancelConfirmMessage` ("Cancelling is final... can no longer be started, edited or completed", TR "İptal işlemi geri alınamaz").
- `VALID_TRANSITIONS.CANCELLED = ['DRAFT']` in `workOrderService.ts:348` allows re-opening through the API. The UI has no reopen button, so users cannot do it from this screen, but the statement is not true of the system (and the scheduler docs rely on it as "the cycle was decided"). Soften the text ("cannot be undone from here"), or remove the transition.

### REV-F-08 Low. Inbound webhook HMAC now verifies raw bytes: contract change for existing senders
- Commit ab4e1779. `routes/integrations.ts:359-361`, `index.ts:372-381`.
- Old contract: HMAC over `JSON.stringify(parsedBody)`. New: raw bytes. A sender that signs compact JSON but transmits a pretty-printed or differently escaped body, or one that re-serialises after signing, now gets 401. This is correct security-wise and is unlikely to hit anyone (no known production senders), but the doc comment and the integration setup docs should state "sign the exact bytes you send".

### REV-F-09 Low. Webhook fallback id gives no real idempotency
- Commit ab4e1779. `integrations.ts:437-440`. Without `externalWOId` the fallback is `EXT-<signature>`. The signature is already the replay key (409 on repeat within 10 min), and any re-delivery with a fresh timestamp has a new signature, so a second WO is created. Only a sender that supplies `externalWOId` gets dedupe. Cross-tenant/cross-integration leakage is NOT possible: the mapping lookup is by `(integrationId, externalWOId)` on the tenant-scoped client and the unique matches `@@unique([integrationId, externalWOId])`. Document that `externalWOId` is required for idempotency, or reject the request without it.

### REV-F-10 Low. Defining `.btn-sm` / `.icon-button` / `.btn-outline` / `.table-card` restyles every existing call site
- Commit 2fc11c37. `frontend/src/index.css:571-620`, `:843-890`.
- These classes were previously undefined (no-ops). `.btn-sm` is declared after `.btn-primary/.btn-secondary`, so ~25 existing `btn-primary btn-sm` / `btn-secondary btn-sm` buttons (WorkOrderMaterials, Settings, Maintenance, FacilityDetail, WorkOrderDetail, Manuals) shrink from 44px to 40px height with 12px/6px padding on desktop (44px only under `pointer: coarse`). This is in both themes. `.btn-outline` now applies to Reports/FacilitySetup. Not a defect in itself, but unreviewed visual change; confirm intent. No collision with another definition (grep found none).

### REV-F-11 Low. Boot run is safe for work-order creation only
- Commit ab4e1779. `index.ts:735-748` runs both functions 30 s after start. With API + worker both booting, the per-part advisory lock correctly prevents duplicate WOs (the loser sees the winner's row and creates nothing, so no double notification). The overdue-WO notification scan (`workOrderScheduler.ts` overdue loop) and `checkMaintenanceNotifications` still read-then-`createMany` with no lock, so two simultaneous runs can write duplicate daily notifications. Pre-existing, but the commit text implies the boot overlap is solved.

## Checked and sound
- Scheduler dedupe: calendar parts with intervals; completed+approved gives a new `nextMaintenanceDate` and exactly one new WO at the right date; edited part date (a COMPLETED WO from an old date does not block); parts with no `nextMaintenanceDate` are excluded by the query; running-hour parts are handled by `pmTriggerService` (open-status arm blocks both ways).
- Existing duplicate open WOs in production data: `findFirst` simply finds one and skips; no wedge, no cleanup needed.
- Advisory lock: `hashtextextended(text,0)` 64-bit, key includes companyId+partId so no practical collision between tenants/parts. Held only for 2 reads + 1 insert inside a default 5 s interactive transaction; waiters wait on the same part only. Number retry wraps the whole transaction.
- Keyset batching: orders by `id`, cursor on `id`, `skip:1`; rows changing between batches cannot skip or repeat rows (only a hard-deleted cursor row would end the scan; parts are soft-deleted).
- Soft-deleted WO, archived facility, inactive/suspended/expired company, deactivated assignee, cross-company assignee: all excluded/ignored as claimed. ON_HOLD counts as open (consistent with dashboard/stats and shift handover).
- Retry helper: max 3 attempts, only P2002 whose target includes `workOrderNumber`; other unique violations (mapping, `id`) pass through. `createWorkOrder` is only called with the top-level client, so a retry is not trapped in an aborted outer transaction.
- Audit writes: inside the same transactions after the claim; rows not written when the claim loses; FK/nullable/enum cannot make a transition fail.
- Webhook: raw body captured only on the two webhook paths; mapping unique correct; concurrent same-id deliveries resolved by P2002 rollback then `sendProcessed`; replay key released on 500 only; priority validated before key consumption matters.
- Migration `20261114120000_work_order_child_indexes`: index names/columns match Prisma default naming for the three `@@index` lines (all < 63 chars), `IF NOT EXISTS` is harmless to `migrate diff`, timestamp sorts last, locking claim is reasonable for these tables.
- Turnstile timeout: `AbortSignal.timeout` is inside the existing try, fails closed.
- Compliance: backend returns `compliantChecks` (count) and `compliancePercentage` (0-100); the new frontend formula weights by check count; zero-check and no-facility (all 0) cases do not divide by zero. Mismatch between the old `compliancePercentage > 0` heuristic and the API is fixed.
- `usePageClamp`: no loop (idempotent `setPage`), does nothing while `total` is undefined (new key = no data), page state is local (no URL/back-button interaction), `limit` matches the server in all three pages, empty result clamps to 1.
- Kanban queries invalidate through `['workOrders']` prefix (detail page, create modal, materials); filters (type/priority/facility/search) are applied to all five columns; totals come from `pagination.total`; cap 100 matches the API cap; list view is unchanged.
- Modal stack: Escape/Tab act only on the topmost modal; stacked confirm dialogs close one at a time; completion modal blocks close while `submitting`. Confirmation added for WO cancel, PO cancel, material request cancel, time-entry delete; no flow was found that now deletes/cancels without confirmation or becomes impossible.
- Tokens: `.auth-light` re-declares the new on-colour tokens; `btn-success` uses `ok-strong` (same value as `ok` in dark; only the darker light-theme fill changes, used in 6 places); no other theme scope lacks the tokens.
- `safeExternalUrl`: backend validator already stores only absolute http(s) URLs, so the guard cannot hide a legitimate link; both link sites use it.
- i18n: all new keys exist in all 11 locales; `{{shown}}/{{total}}/{{step}}` placeholders intact (the only placeholder mismatches in the locale files are pre-existing `surveys.selectFacilityHint` / `personnel.capacity.available`). Turkish strings are natural and use the app's existing term "satın alma emri". Optional polish: `workOrders.columnShowing` could read "Toplam {{total}} iş emrinin {{shown}} tanesi gösteriliyor"; `nav.primary` "Ana gezinme" is fine for an aria-label ("Ana menü" is the more common wording).
- Landing: every generated page ships one language only (no L-tr/L-en remnants, 0 `||`), the language switch on each page links to the counterpart page (tr/urun <-> en/product etc.), hreflang pairs are reciprocal with x-default = English, sitemap has 26 canonical indexable URLs each with lastmod and alternates, legacy `.html` stubs are noindex, gateway root is noindex with canonical /en/, JSON-LD parses on all pages and contains no rating/offer/review/sameAs. JSON-LD FAQ is generated from the visible FAQ, so it cannot drift. Copy checked against the capability list: no automatic-reminder, offline, class-approval, customer or price claim; the FAQ states plainly that Neryth is NOT class-approved. Turkish copy is natural ("vize tarihleri" for endorsement is correct maritime usage). Organisation JSON-LD `addressCountry: TR` and founders match the About page.
- `#8F5509` is a single token (`--accent-text`); the only dark section is `.outro`, where `h2 em` is overridden to `--accent-2`, and the buttons there are `.btn`, so nothing becomes unreadable. The footer is on paper.
- Performance-budget fix now fails if no eager home image is found (it no longer measures nothing); the test asserts it.
- Tests: the Postgres-backed scheduler/webhook suites silently skip without the env var, but `.github/workflows/ci.yml:211-224` runs both with a service DB. Mock-based tests assert the lock call, cursor shape and claim-lost behaviour. No `it.skip` / `it.fails` / `.todo` found in the changed test files. Gaps: no test for reject-then-regenerate (REV-F-01) or reschedule-then-complete (REV-F-02); the kanban test only covers the happy path (no failing column).

## Not checked
DB-backed tests (DB down), full frontend/landing suites (another process running), dark-mode visual regressions beyond reading token values, `Layout.tsx` avatar contrast with `--n-on-accent` in dark, whether the Maintenance delete mutation shows the 403 text.
