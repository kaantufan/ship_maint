# Neryth - Functional and Integration Audit (raw)

Repo: `00-source/neryth-audit-20261114.nosync`, branch `audit/full-system-audit-20261114` @ 53d6ee9f. Date 2026-11-14.
Mode: static code reading only (no server, no DB, no network, no tracked file modified).

Evidence tags used below:
- **[V]** = I read the code path myself and the `file:line` cited is what I saw.
- **[S]** = taken from a delegated read-only sub-audit (integrations; i18n + list pages). Where I re-read the lines myself it says **[S, re-checked]**; otherwise treat it as reported-but-not-independently-confirmed.
- Class: **Confirmed** (code proves it), **Potential** (needs runtime proof; the test is named), **Design gap** (works as coded but the product promise is not met), **Optional**.
- Line numbers are under `backend/src` or `frontend/src` unless a path says otherwise.

---

## 1. Feature inventory (Part 1)

Legend: Mobile = `mobile/` app has a screen/endpoint for it (field subset only: `routes/mobile.ts` exposes auth, devices, bootstrap, field requests/my-work/assets/QR/work-order commands, sync batches, attachments, privacy). Tests = a `*.test.ts` for the route or service exists in repo (not run by me).

| Module | Backend route(s) | Main service | Frontend page(s) | Mobile | Tests | Sector / feature gate | Notes |
|---|---|---|---|---|---|---|---|
| Auth / session / 2FA | `auth.ts`, `adminAuth.ts` | `authService.ts` | Login, ForgotPassword, ResetPassword, EmailVerification, VerifyEmailResult, DeviceReset, MyAccount, DeviceManagement | y (own auth) | y | none | `GET /auth/verify-email` redirects to SPA; only POST consumes token |
| Self-registration / evaluation | `registration.ts` | `subscriptionLifecycleService.ts`, `selfServiceVerificationCommandService.ts` | Register | n | y (3 files) | env `isSelfRegistrationEnabled` | Flow: register -> email verify -> platform-admin approval -> 30-day evaluation (2 users / 1 facility) |
| Subscription / plan limits | `subscription.ts`, middleware `planLimits.ts` | `planService.ts`, `tenantQuotaService.ts`, `planDefinitions.ts` | Subscription, SubscriptionManage | n | y | plan | **No billing provider is wired** (Paddle = readiness evaluator only). Plans are set by platform admin |
| Users / invitations (current) | `tenantAccess.ts` | `tenantAccessService.ts`, `tenantAccessInvitationDelivery.ts` | AccessManagement | n | y | role + rank perms | Quota re-checked under tenant row lock (`tenantAccessService.ts:731,1314`) |
| Personnel (legacy) / ranks / shifts | `personnel.ts`, `ranks.ts`, `shifts.ts` | `shiftHandoverService.ts` | Personnel, ShiftHandover | n | y | RANKS universal | `POST /personnel`, `/bulk-approve`, `/bulk-delete`, `/restore`, `/:id/reset-password`, `/:id/resend-confirmation` have **no frontend caller** (superseded by tenantAccess) |
| Facilities / facility types / sector | `facilities.ts`, `facilityTypes.ts` | `facilityService.ts` | Facilities, FacilityDetail, FacilitySetup, MyFacilities | via bootstrap | y | sector presets (`config/sectorPresets.ts`) | |
| Fleet / sites | `fleet.ts` | - | FleetDashboard | n | y | `checkFacilityFeature('FLEET')` (`routes/index.ts:197`) | CLAUDE.md lists Fleet as universal; code gates it |
| Systems / parts / BOM | `systems.ts`, `parts.ts`, `bom.ts` | - | FacilityDetail (tree), Maintenance | read-only (assets) | y | universal | no standalone asset page; `/assets` route exists in `App.tsx` |
| Running hours | `runningHours.ts` | - | inside FacilityDetail/Maintenance | n | **n** (no `runningHours.test.ts`) | universal | monotonic counter enforced (`runningHours.ts:96`) |
| Measurements (manual) | `measurements.ts` | `measurementService.ts` | components/measurements/ManualMeasurementForm | n | y | universal | `GET /measurements` has no UI consumer |
| QR / scan | `qrCodes.ts`, `scan.ts` | `qrCodeService.ts` | QRCodeButton, QRPrintSheet, ScanRedirect | y | y | universal | |
| Documents / manuals / RAG | `documents.ts`, `manuals.ts` | `documentMalwareScanService.ts`, workers | Manuals | n | y | MANUALS | Upload -> BullMQ malware scan -> `malwareScanStatus` gate (`manuals.ts:888`). `POST /documents|manuals/:id/malware-scan-retry` have no UI |
| Planned maintenance (calendar) | `maintenance.ts`, `maintenanceTypes.ts` | `maintenanceService.ts`, `utils/workOrderScheduler.ts`, `utils/notifications.ts` | Maintenance | n | service y; **scheduler n** | universal | scheduler runs via pg-boss daily 06:00 UTC + 30 s after every API boot (`index.ts:726`) |
| PM thresholds (counter-based) | `pmThresholds.ts` | `pmTriggerService.ts` | **none** | n | y | none | **No frontend caller anywhere**; only `POST /pm-thresholds/check` triggers it; nothing calls it from running-hours entry |
| Work orders | `workOrders.ts`, `workOrderMaterials.ts`, `workOrderComments.ts` | `workOrderService.ts`, `workOrderMaterialService.ts`, `workOrderCommentService.ts` | WorkOrders, WorkOrderDetail | y (commands) | y | universal | state machine `workOrderService.ts:342` |
| Checklists | `checklists.ts` | `checklistService.ts` | Checklists | partial | y | CHECKLIST universal | |
| Time tracking | `timeEntries.ts` | `timeEntryService.ts` | **none** (`components/workorders/WorkOrderTimer.tsx` is imported by no page) | n | n | none | mounted at `/time-entries` but paths are `/work-orders/:id/timer/*`, so real URLs are `/time-entries/work-orders/:id/timer/start` and `/time-entries/time-entries/:id` |
| SLA | `sla.ts` | `slaService.ts` | SLAs | n | y | `slaEnabled` per facility | **Configs can be created but are never attached to work orders** (FUN-01) |
| Inventory | `inventory.ts`, `parts.ts` | `inventoryService.ts`, `inventoryScopeService.ts` | Inventory | n | y | universal | idempotent command model, no negative stock |
| Suppliers | `suppliers.ts` | - | Suppliers | n | n | universal | |
| Material requests -> PO -> receiving | `materialRequests.ts`, `purchaseOrders.ts`, `procurementInbox.ts`, `procurementReconciliation.ts` | `materialRequestService`, `purchaseOrderService`, `purchaseReceiptService`, `procurementWorkflowService` | MaterialRequests, MaterialRequestDetail, PurchaseOrders, PurchaseOrderCreate, PurchaseOrderDetail | n | y | universal | `GET /procurement/reconciliation` and `/procurement-inbox/approvals` have no UI consumer |
| Certificates | `certificates.ts` | `certificateService.ts` | Certificates, CertificateCreate, CertificateDetail | n | y | `CERTIFICATES` (maritime etc.) | no expiry job (FUN-04) |
| Surveys | `surveys.ts` | `surveyService.ts` | Surveys, SurveyCreate, SurveyDetail | n | **n** (no service/route test) | `SURVEYS` | frontend `services/api/surveys.ts` builds `/surveys${query}` (string concat, not a missing route) |
| Compliance | `compliance.ts` | `complianceService.ts` | Compliance, ComplianceDetail | n | y | `COMPLIANCE` | headline % wrong (FUN-06) |
| Dashboard | `dashboard.ts` | inline | Dashboard (+ `PredictiveWidgets`) | n | **n** | per-sector KPI variants | 30 s in-process cache (`dashboard.ts:60`) |
| Reports | `reports.ts` | `services/reporting/*` | Reports | n | y | `advancedReports` plan flag | export hard-codes `tr-TR`/TRY (FUN-I18N-04) |
| Predictions / AI | `predictions.ts`, `ai.ts` | `services/ai/*`, `predictionWorker` | PredictiveWidgets, AssistantDock, WorkOrderCopilot | n | y | AI kill switch + plan quota | |
| Notifications (in-app + SSE) | `notifications.ts`, `notificationStream.ts` | `utils/notifications.ts` | NotificationBell | push only | y | none | email/preferences largely dead (FUN-05) |
| Notification preferences | `notificationPreferences.ts` | `notificationDispatcher.ts` (**unused**) | **none** | n | y | none | no UI, no consumer except procurement outbox |
| Search | `search.ts` | - | CommandPalette | n | **n** | none | |
| API keys / External API / Zapier | `apiKeys.ts`, `externalApi.ts` | `apiKeyScope.ts` | components/ApiIntegrationsSettings | n | y | `apiAccess` plan flag | |
| Integrations (inbound webhook) | `integrations.ts` | - | ApiIntegrationsSettings | n | y | - | blocked by CSRF (INT-02) |
| Outbound webhooks | `webhooks.ts` | `webhookService.ts` | ApiIntegrationsSettings | n | y | - | **never emitted** (INT-01) |
| Branding / custom domain | `branding.ts`, `admin.ts` domains | `customDomainService.ts` | BrandingSettings | n | y | `customDomain` plan flag | |
| Support / feedback / error-report | `support.ts`, `feedback.ts`, `errorReport.ts` | - | Support, FeedbackWidget | n | y | none | |
| Demo seed | `demo.ts` | `demoSeedService.ts` | Onboarding, DemoDataSettings | n | y | none | |
| Admin plane (tenant) | `admin*.ts`, `godDashboard.ts` | `admin*Service.ts` | `pages/admin/*` and `god-dashboard/` | n | y | admin perms + step-up | |

Dead / unreachable / mismatched (grep of frontend API layer vs `routes/index.ts` mount table, 344 frontend call sites vs 412 backend routes):
- Frontend calls with **no backend route**: none (the only apparent misses, `/surveys` + query string and `/csrf-token`, resolve: `/api/csrf-token` is `index.ts:511`; `/reports/:id/export/pdf` matches `reports.ts:513`).
- Backend routes with **no client** (web + mobile): `pm-thresholds/*`, `time-entries/*`, `notification-preferences/*`, `personnel` legacy mutators, `predictions/*` detail endpoints (only `dashboard-summary` used), `documents|manuals/:id/download` direct, `POST /sla/attach`, `GET /measurements`, `POST /webhooks/:id/replay`, `POST /api-keys/:id/rotate`, `POST /integrations/webhook/receive` (external sender by design), `GET /procurement/reconciliation`, `GET /procurement-inbox/approvals`.
- Dead code: `services/notificationDispatcher.ts` (no importer), 25 `send*Email` functions in `services/emailService.ts` (only `sendPasswordResetEmail` has a caller), `frontend/src/services/offlineAPI.ts` mutation layer (Electron adapter hard-disabled, `offlineAPI.ts:18-21`), `WorkOrderTimer.tsx`, `ON_HOLD` work-order status (no code path sets it).

---

## 2. Findings

Counts (INT-23 is a cross-reference to FUN-05 and not counted twice): Critical 0, High 15, Medium 33, Low 17. Verified-OK list is in section 4.

### 2.1 Core workflow findings (FUN)

#### FUN-01 - High - Design gap/Confirmed - SLA module never attaches an SLA to a work order [V]
- Workflow: SLA (item 5/6).
- Evidence: `frontend/src/services/api/sla.ts:73` defines `attach`, but its only importer `pages/SLAs.tsx:46-71` calls `list/breaches/create/update`. Backend `services/slaService.ts:337` `attachSLAToWorkOrder` has one caller, `routes/sla.ts:312`. `createWorkOrder` (`workOrderService.ts:391-466`) and `completeWorkOrder` (`:740-860`) never touch `workOrderSLA`. `respondedAt`/`resolvedAt` (schema `:2309-2310`) are written nowhere (grep: the only `resolvedAt:` hit is an unrelated mobile recovery receipt, `mobileFieldOperationsService.ts:1380`). `escalateWorkOrder` (`slaService.ts:428`) has no caller. `reportEngine.ts:348-350` counts `resolvedAt IS NULL AND resolutionDeadline < NOW()` as breached.
- Impact: an admin can configure SLAs, but no work order ever gets one, so `/sla/breaches` is always empty, dashboard `slas` is 0, SLA reports show nothing/wrong, and no SLA warning/breach notification exists. The "universal SLA module" in CLAUDE.md is non-functional end to end.
- Root cause: attach is a manual manager API with no UI; no lifecycle hooks write response/resolution timestamps; no scheduler escalates.
- Smallest fix: (a) in `workOrderService.createWorkOrder` after create, look up the facility's single active `SLAConfig` (the model has no priority key, `schema.prisma:2275`) and `workOrderSLA.create` in the same transaction; (b) in `changeWorkOrderStatus` (to IN_PROGRESS) set `respondedAt` if null; (c) in `completeWorkOrder` set `resolvedAt`; (d) add an SLA escalation job in `services/jobQueue.ts`.
- Test: extend `services/slaService.test.ts` (attach-on-create, resolvedAt on complete) and `__tests__/routes` work-order create test.

#### FUN-02 - High - Confirmed - Planned-maintenance generator creates a duplicate work order every day until the previous one is approved [V]
- Workflow: planned maintenance generation (item 5).
- Evidence: `utils/workOrderScheduler.ts:50-56` treats only `DRAFT|OPEN|IN_PROGRESS` work orders as "already open"; `:75` skips otherwise. `completeWorkOrder` creates a `PENDING` maintenance record (`workOrderService.ts:790-806`) and the part's `nextMaintenanceDate` only advances when a manager APPROVES (`maintenanceService.ts:482-505`). Between completion and approval the part is again inside its warning window with no open WO.
- Impact: every 06:00 UTC run (plus the +30 s boot run, `index.ts:726-736`) creates another PLANNED WO for the same due cycle, emails/in-app-notifies admins each time. A `CANCELLED` planned WO also regenerates the next day. For small crews where nobody holds `canApprove`, the part never resets and WOs pile up forever.
- Root cause: dedupe key is "an active WO exists", not "a WO exists for this due cycle".
- Smallest fix: in `generatePlannedWorkOrders`, treat any non-cancelled-by-user WO with `partId = part.id AND type = 'PLANNED' AND scheduledDate = part.nextMaintenanceDate` (any status, soft-deleted included) as already generated; additionally skip parts with a `PENDING` maintenance record. Add a partial unique index `(companyId, partId, scheduledDate) WHERE type='PLANNED'` so a concurrent boot-run and cron cannot double-insert (see FUN-03).
- Test: new `utils/workOrderScheduler.test.ts` (no scheduler test exists; only mocked in `services/jobQueue.test.ts`): completed-WO + pending record => no new WO; two concurrent invocations => one WO.

#### FUN-03 - High - Confirmed - Scheduler uses the un-scoped Prisma client: soft-deleted rows count as live, inactive facilities still generate work [V]
- Evidence: `utils/workOrderScheduler.ts` imports `prisma` from `config/database.ts` (no soft-delete extension; the `tenantPrisma` extension only filters `findMany/findFirst/count`, `config/tenantPrisma.ts:208-238`).
  - `:50-56` the `workOrders` include has no `deletedAt: null`: a user-deleted DRAFT/OPEN auto-WO (`routes/workOrders.ts:741-775` only sets `deletedAt`) keeps blocking regeneration for that part permanently.
  - `:179-194` overdue query has no `deletedAt: null`: assignees of a deleted overdue WO get a `WORK_ORDER_OVERDUE` notification every day.
  - `:20-39` and `utils/notifications.ts:119-139` filter `facility.deletedAt: null` but not `facility.isActive`, so archived facilities keep producing WOs/notifications that nobody can open (`workOrderService.ts:164-168` rejects inactive facility). The dashboard excludes them (`routes/dashboard.ts:30`), so numbers disagree.
  - `:96-97` assignee = `part.assignments[0]` with no `isActive`/role/facility check, bypassing `validateWorkOrderRelations` (`workOrderService.ts:266-337`, which requires an active TECHNICIAN assigned to the facility).
  - Concurrency: no unique constraint; boot run + cron run on different replicas can both pass the check (Potential: run two `generatePlannedWorkOrders()` in parallel against a test DB).
- Impact: PM silently stops for a part after someone deletes its generated WO; ghost notifications; WOs on archived facilities; WOs assigned to deactivated users.
- Smallest fix: add `deletedAt: null` to the overdue query, `facility.isActive: true` to both part queries, filter `assignments` by `user: { isActive: true, deletedAt: null, role: 'TECHNICIAN', facilityAssignments: { some: { facilityId } } }`; adopt the FUN-02 dedupe key.
- Test: `utils/workOrderScheduler.test.ts` (new).

#### FUN-04 - High - Confirmed - Certificate and survey expiry are never evaluated; stored status goes stale [V + S]
- Workflow: certificates/surveys/compliance (item 8).
- Evidence: `services/jobQueue.ts:224-278` schedules no certificate/survey job. `checkExpiryStatus` (`certificateService.ts:488`) has exactly one caller, the manual admin route `routes/certificates.ts:144`. `status` is computed once at create/update (`:268,349,431`). List filter and stats use the stored column (`certificateService.ts:118-120`, `:538-546`); dashboard/fleet use live `expiryDate` (`dashboard.ts:190`, S: `fleet.ts:107`). No code emits `CERTIFICATE_EXPIRING|EXPIRED|SURVEY_DUE|SURVEY_OVERDUE` notifications (grep of `NotificationType.CERT|SURVEY` returns nothing); the email functions exist but are dead (FUN-05). Survey `OVERDUE`/`DUE_SOON` are filterable but never written (S: `lib/surveyLabels.ts:54-70`, `surveyService.ts:639-655` computes overdue live).
- Impact: for maritime tenants (primary segment) a lapsed class/statutory certificate shows ACTIVE in the list, Expired filter and stats until an admin presses "Check expiry"; no one is reminded before expiry. This is the core compliance promise.
- Smallest fix: add `CERTIFICATE_EXPIRY` and `SURVEY_STATUS` jobs in `jobQueue.ts` (daily) that call `checkExpiryStatus` per company and create `CERTIFICATE_EXPIRING/EXPIRED` and `SURVEY_DUE/OVERDUE` notifications at 90/60/30/7/0 days with a dedupe key (same pattern as `utils/notifications.ts` `dailyKey`); derive the list filter from `expiryDate` rather than the stored column.
- Test: extend `services/certificateService.test.ts`; add a job test beside `services/jobQueue.test.ts`.

#### FUN-05 - High - Confirmed - Operational email notifications and notification preferences are dead code [V]
- Evidence: `services/notificationDispatcher.ts` is imported by no production file (grep `notificationDispatcher'`); `dispatchToFacilityAdmins` only referenced inside it. Of the 25 senders in `services/emailService.ts`, only `sendPasswordResetEmail` has a caller (`routes/personnel.ts:8`); `sendWorkOrderAssignedEmail`, `...Overdue`, `sendSLAWarningEmail`, `sendCertificateExpiringEmail`, `sendLowStockEmail`, `sendMaintenanceOverdueEmail`, `sendRunningHoursDueEmail`, `sendSurveyDueEmail`, etc. have zero callers. In-app rows are written by `utils/notifications.ts:49-98` and ~12 service sites with no preference lookup. `/notification-preferences/preferences` has no frontend or mobile consumer (grep of both trees), and preferences are honoured only by the procurement outbox (`procurementCommandService.ts:285`, `notificationOutboxService.ts:339`).
- Impact: no WO-assigned, overdue, low-stock, certificate or maintenance email is ever sent; users cannot opt in/out of anything; the `EMAIL_DEFAULT_ENABLED` list in `notificationPreferences.ts:46` is fiction. In-app is the only channel (plus mobile push for field events).
- Smallest fix (decide first): either (a) wire `createNotification/createBulkNotifications` (`utils/notifications.ts`) to call `dispatchNotification` after insert for the mapped types and add a Settings > Notifications tab calling `GET/PUT /notification-preferences/preferences`; or (b) delete `notificationDispatcher.ts`, the 24 dead senders and the preferences route, and remove promises of email alerts from marketing/docs.
- Test: new `utils/notifications.test.ts` (none exists) for preference-respecting dispatch.

#### FUN-06 - High - Confirmed - Compliance page headline percentage is always 0 or 1 [V]
- Evidence: `frontend/src/pages/Compliance.tsx:71-72`: `totalCompliant = sum(totalChecks * pct/100)` is a count, then `overallPercentage = Math.round(totalCompliant / totalChecks)` (no `* 100`).
- Impact: 80 % compliance renders "1 %". Regulated-compliance dashboard headline is wrong for every tenant with frameworks.
- Fix: `Math.round(totalCompliant / totalChecks * 100)`.
- Test: new `pages/Compliance.test.tsx` (none exists; sibling `ComplianceDetail.test.tsx` exists).

#### FUN-07 - High - Confirmed - Work-order Kanban is built from the first page of 20 rows and omits DRAFT/CANCELLED [V + S]
- Evidence: `frontend/src/pages/WorkOrders.tsx:134-143` sends `page` only (no `limit`), so the backend default applies (S: `workOrders.ts:183`, default 20, ordered by priority `:216`); Kanban groups that page client-side; `:207` `kanbanColumns = ['OPEN','IN_PROGRESS','ON_HOLD','COMPLETED']`. `ON_HOLD` is never set by any code path (`workOrderService.ts:342-348` has no transition to/from it), so that column is permanently empty; DRAFT (and CANCELLED) work orders never appear while the Draft stat card counts them.
- Impact: column counts and contents are wrong for any tenant with > 20 work orders; created DRAFT WOs seem to vanish in Kanban mode.
- Fix: in Kanban mode request one query per column with `limit=100&status=...`, add a DRAFT column, drop ON_HOLD (or implement the transition).
- Test: `pages/WorkOrders.test.tsx`.

#### FUN-08 - High - Confirmed (code) - Purchase-order list gets stuck on an empty page after changing a filter [S, re-checked]
- Evidence: `pages/PurchaseOrders.tsx:60-79` keeps `page` in state and includes it in the query; no effect resets it when `statusFilter/supplierFilter/searchQuery/currentFacility` change (S: only Previous/Next call `setPage`, `:306,314`); footer hidden when `total <= limit` (`:296`). Compare `WorkOrders.tsx:145-147`, which does reset.
- Impact: on page 2, applying a filter yielding 5 rows shows an empty list with no pager.
- Fix: `useEffect(() => setPage(1), [statusFilter, supplierFilter, searchQuery, currentFacility?.id])`.
- Test: `pages/PurchaseOrders.test.tsx`.

#### FUN-09 - High - Design gap - Counter-based PM never produces work orders; PM thresholds are one-shot and unreachable [V]
- Evidence: hours-based due state is used only for notifications (`runningHours.ts:152-215`, `utils/notifications.ts:280-370`); `generatePlannedWorkOrders` is date-only. `checkAndTriggerPM` (`pmTriggerService.ts:546`) is invoked solely by `POST /pm-thresholds/check` (`routes/pmThresholds.ts:251`), no frontend/mobile caller, and `runningHours.ts` never calls it. A threshold fires once: query requires `lastTriggeredAt: null` (`pmTriggerService.ts:~466`) and is never re-armed except by editing `triggerValue`.
- Impact: "every N running hours" PM (core marine/industrial need, V7.5 audit sells it) only yields in-app notifications; with thresholds the 2nd cycle never fires.
- Fix: after the reading transaction in `runningHours.ts` call a recurring-capable trigger (`nextMaintenanceHours <= reading` and no open WO for part), create the WO with the same dedupe key as FUN-02, and on approval of the resulting maintenance record advance `nextMaintenanceHours` (already done at `maintenanceService.ts:493-499`). Either add UI for thresholds or remove the routes.
- Test: `routes/pmThresholds.test.ts`, new running-hours route test.

#### FUN-10 - Medium - Confirmed - Approving an older/future maintenance record rewinds or jumps the part's schedule and hours [V]
- Evidence: `maintenanceService.ts:482-505` sets `lastMaintenanceDate = performedDate`, `nextMaintenanceDate = performedDate + interval`, and `currentRunningHours = record.runningHoursReading` unconditionally. `validators.ts:181-201` has no upper bound on `performedDate` and does not compare `runningHoursReading` with `part.currentRunningHours`; the live running-hours route does enforce monotonic (`runningHours.ts:96-105`, CAS at `:140`).
- Impact: approving record A (Jan) after record B (Feb) moves next-due back; a future-dated or typo hours reading (99999) moves the counter and next due; the running-hours endpoint then refuses lower readings (`PUT /parts/:id` can correct it, `parts.ts:517-545`).
- Fix: in `reviewMaintenanceRecordInTransaction` only apply the part update when `performedDate >= part.lastMaintenanceDate` (and `hoursReading >= currentRunningHours`); validate `performedDate <= now + 1 day` in `validateMaintenanceCreate`.
- Test: `services/maintenanceService.test.ts`.

#### FUN-11 - Medium - Confirmed - Deleting an APPROVED maintenance record does not roll back the part's dates/hours; changing a part's interval does not recompute next due [V]
- Evidence: `maintenanceService.ts:617-668` ends with `tx.maintenanceRecord.delete` only (admin may delete approved records, `:645-648`). `PUT /parts/:id` (`parts.ts:517-545`, `updatePartWithVersion` `:48-95`) writes `maintenanceIntervalDays/maintenanceIntervalHours/runningHoursEnabled` but never recomputes `nextMaintenanceDate/nextMaintenanceHours`; `POST /parts` (`:450-461`) seeds next due as `now + interval` and offers no way to pass real last/next dates.
- Impact: ghost schedule after delete; enabling running hours on an existing part leaves `nextMaintenanceHours = null` so hour reminders never fire; imported fleets get wrong first due dates.
- Fix: on delete of APPROVED, recompute part last/next from the latest remaining APPROVED record; in `updatePartWithVersion` recompute next values when interval/hours fields change.
- Test: `routes/parts.test.ts`, `services/maintenanceService.test.ts`.

#### FUN-12 - Medium - Confirmed - Cancelling or deleting a work order strands consumed materials [V]
- Evidence: `changeWorkOrderStatus` (`workOrderService.ts:662-728`) allows `IN_PROGRESS -> CANCELLED` with no material/timer check; `workOrderMaterialService.ts:404-406` then refuses returns for CANCELLED work orders; `DELETE /work-orders/:id` (`routes/workOrders.ts:741-775`) permits any non-COMPLETED status, deletes checklist rows and sets `deletedAt` in two separate non-atomic calls, no stock return.
- Impact: parts consumed on a cancelled/deleted job stay deducted and cannot be returned without reopening (CANCELLED -> DRAFT has no UI); a failed second call leaves a WO without its checklist.
- Fix: block cancel/delete when material lines exist unless returned (409 `WORK_ORDER_HAS_MATERIALS`), or auto-create return commands; wrap the delete in `db.$transaction`.
- Test: `routes/workOrders.test.ts`, `services/workOrderMaterialService` tests.

#### FUN-13 - Medium - Confirmed - Server does not restrict who may cancel/start a work order; UI does [V]
- Evidence: `PATCH /work-orders/:id/status` (`routes/workOrders.ts:544-562`) requires TECHNICIAN + facility access only; `changeWorkOrderStatus` receives `{id, companyId}` and checks neither assignee nor `WORK_ORDER_MANAGE`. The detail page only shows Cancel to `canManage` (`WorkOrderDetail.tsx:~352`). `complete` likewise lets any facility technician complete any WO (`lockAuthorizedWorkOrderExecution`, `workOrderService.ts:110-253`, checks facility assignment only).
- Impact: a technician can cancel a colleague's/manager's WO by calling the API; UI and API disagree.
- Fix: in the route add `hasPermission('WORK_ORDER_MANAGE')` when `status === 'CANCELLED'` and require assignee-or-manager for IN_PROGRESS/complete.
- Test: `routes/workOrders.test.ts`.

#### FUN-14 - Medium - Confirmed - Registration: same-email re-registration returns 500; workspace collision returns "check your email" with nothing sent [V]
- Evidence: `registration.ts:214-223` maps only `SUBDOMAIN_TAKEN`/`P2002` to the 202 envelope. `createPendingEvaluation` throws `SubscriptionLifecycleError('EVALUATION_ALREADY_CLAIMED')` when `emailHash` already enrolled in another company (`subscriptionLifecycleService.ts:111-128`); it is not mapped, so the route returns 500 `REGISTRATION_FAILED` (tests only cover `P2002` and a primitive failure, `registration.test.ts:129-157`). A workspace-code clash replies `202 ... Check your email` (`:216-218`) and sends nothing.
- Impact: a user whose first attempt expired/was rejected, or who retries with another workspace code, gets an opaque 500; a user who picks a taken code waits for an email that never comes and there is no availability check in the form. Also a 500-vs-202 oracle for "email already used", contrary to the anti-enumeration design.
- Fix: map `EVALUATION_ALREADY_CLAIMED` to the same 202 envelope (and surface a "workspace code unavailable" hint via a rate-limited availability check keyed to the Turnstile token).
- Test: `routes/registration.test.ts`.

#### FUN-15 - Medium - Confirmed (code) - Certificates facility filter vs feature gate disagree [V]
- Evidence: `routes/index.ts:218` gates `/certificates` through `facilityResolver` -> `checkFacilityFeature('CERTIFICATES')`, which resolves facility from `?facilityId` first, then `X-Facility-ID` (`facilityResolver.ts:50-55`; the client adds the header from the current facility, `services/client.ts:166-171`). `GET /certificates` then scopes data by `req.query.facilityId` or all assigned facilities (`certificates.ts:50-80`). The page's facility dropdown lists every facility (`Certificates.tsx:90-95`).
- Impact: picking a facility whose sector has no CERTIFICATES gives 403 `FEATURE_DISABLED`; with "all facilities" while the current facility is non-maritime the whole page 403s though other assigned facilities have certificates; conversely "all" returns rows from facilities where the feature is off. Same pattern for surveys/compliance.
- Fix: for list/stats endpoints gate on the facility actually queried and, when none, filter `facilityId in (assigned facilities whose sector enables the feature)`; hide non-enabled facilities in the dropdown.
- Test: `routes/certificates.test.ts`, `routes/compliance.facility.test.ts`.

#### FUN-16 - Medium - Confirmed - Facilities list: Parts count always 0, deleted systems counted, archived facilities invisible [V]
- Evidence: `routes/facilities.ts:71-86` selects `_count: { systems, assignments, workOrders }` only; `pages/Facilities.tsx:333` renders `facility._count?.parts || 0`. `_count.systems` and the `systems` include are not filtered by `deletedAt` (relation counts bypass the tenant extension); list is `isActive: true` only (`:60`), so there is no path to see/restore an archived facility.
- Fix: add `parts` count via `system.parts` aggregation, use `_count: { select: { systems: { where: { deletedAt: null } } } }`, accept `?includeInactive=true` for ADMIN.
- Test: `routes/facilities.test.ts`.

#### FUN-17 - Medium - Confirmed - Report CSV corrupts negative numbers [V]
- Evidence: `reportExporter.ts:410-416`: any value matching `^[=+\-@\t\r]` gets a leading apostrophe (formula-injection guard), including genuine negative numerics like `-12.5`. Used by all rows and summary cells (`:363-385`).
- Impact: negative variances/costs export as text `'-12.5`.
- Fix: only prefix when the value is not a finite number (`Number.isFinite(Number(value))` => leave as is).
- Test: `services/reporting/reportExporter.test.ts`.

#### FUN-18 - Medium - Confirmed - Aggregates/groupBy skip the soft-delete filter [V]
- Evidence: `config/tenantPrisma.ts:221-232` adds `companyId` to `aggregate`/`groupBy` but not `deletedAt: null` (unlike `count/findMany/findFirst`). `routes/predictions.ts:297-303,319-326` use `db.workOrder.groupBy` without `deletedAt`.
- Impact: deleted work orders influence top-10 failure candidates and technician workload suggestions.
- Fix: add the `SOFT_DELETE_MODELS` filter in both handlers (honouring `_includeDeleted`).
- Test: `config/tenantPrisma.softDelete.test.ts`, `routes/predictions.test.ts`.

#### FUN-19 - Medium - Design gap - Time tracking exists only in the backend [V]
- Evidence: `routes/timeEntries.ts` (571 lines) mounted at `/time-entries` (`routes/index.ts:164`) with paths already prefixed `/work-orders/...` and `/time-entries/...`, giving `/time-entries/time-entries/active` etc.; no frontend/mobile caller; `WorkOrderTimer.tsx` is imported by no page. `completeWorkOrder` refuses completion while a timer is active (`workOrderService.ts:810-817`) with no UI to stop it.
- Impact: labour hours/cost features advertised in V7.5 audit are unreachable; an API-started timer blocks completion.
- Fix: mount at `/` (or rename inner paths), wire the timer into `WorkOrderDetail`, or delete route + component.
- Test: `routes/timeEntries.test.ts` (none) + `WorkOrderDetail.test.tsx`.

#### FUN-20 - Medium - Potential - PM and notification day boundaries mix local time and UTC [V]
- Evidence: `parts.ts:451-452` seeds next due with local `setDate`; `maintenanceService.ts:186-190` uses UTC arithmetic; `utils/notifications.ts:5-9` builds `dailyKey` from server-local date while jobs are cron'd in UTC (`jobQueue.ts:226-263`); overdue dedupe uses `setHours(0,0,0,0)` (`workOrderScheduler.ts:200-201`). `daysUntilDue` uses `Math.ceil` of ms difference at 06:00 UTC, so a due date stored as midnight in a UTC+3 tenant (maritime/TR) is "due" 3 h early/late relative to the user's calendar day.
- Impact: low in a UTC container (key is stable) but off-by-one-day PM due/overdue labels for non-UTC users; no per-facility time zone exists to fix it.
- Fix: store due as date-only (`@db.Date`) or add `Facility.timezone` and compute day boundaries from it.
- Class: Potential (needs runtime). Test: run `checkMaintenanceNotifications` with `TZ=Europe/Istanbul` and `TZ=Pacific/Auckland` around midnight.

#### FUN-21 - Medium - Design gap - Low-stock alerts only reach company ADMINs, edge-triggered only [V]
- Evidence: `inventoryService.ts:769-780`, `workOrderMaterialService.ts:582-598` notify `role in (ADMIN, SUPER_ADMIN)` company-wide (not facility-scoped, not MANAGER); fire only on the crossing from above to at/below minimum; no `STOCK_OUT` event and no reminder.
- Impact: managers/storekeepers of a facility never see low-stock; admins of other facilities see all.
- Fix: notify facility-assigned MANAGER+ for the item's facility.
- Test: `services/inventoryService.test.ts`.

#### FUN-22 - Low - Confirmed - Work-order action buttons are mislabelled; no restore/pause UI [V]
- Evidence: `WorkOrderDetail.tsx:342-351`: DRAFT button labelled "Start" (`workOrders.start`) only moves to OPEN; OPEN button labelled "Continue" moves to IN_PROGRESS. Valid transitions `CANCELLED->DRAFT` and `IN_PROGRESS->OPEN` (`workOrderService.ts:342-348`) have no button; no REOPEN from COMPLETED exists in the state machine.
- Fix: relabel (Open / Start) and add restore/pause actions or drop the unused transitions.
- Test: `pages/WorkOrderDetail.test.tsx`.

#### FUN-23 - Medium - Confirmed [S] - List-page defects (sub-audit "list pages")
| Id | Sev | Finding | Evidence (S unless marked) |
|---|---|---|---|
| FUN-23a | Medium | Certificates list silently capped at 50, no pager; stats card shows company total | `Certificates.tsx:81`; `certificates.ts:54-55` uses bare `parseInt` |
| FUN-23b | Medium | Maintenance status dropdown counts come from the loaded page (<=20 rows) | `Maintenance.tsx:350-355,391-394` |
| FUN-23c | Medium | Paginated sorts lack an `id` tie-break (WO `workOrders.ts:216-220`, maintenance `:226`, PO `purchaseOrderService.ts:222`, certificates `:142-145` [V]): rows may duplicate/skip across pages (Potential) | |
| FUN-23d | Medium | Unbounded lists, no pagination/cap: inventory, material requests, personnel, surveys, manuals (in-memory facility filter), suppliers (Potential) | `inventory.ts:114-132`, `materialRequestService.ts:96-122`, `personnel.ts:195-221`, `surveyService.ts:141-155`, `manuals.ts:440-459`, `suppliers.ts:66-82` |
| FUN-23e | Medium | `limit`/`page`/`status` query values not validated in certificates and work orders: `limit=abc`/`page=0`/bad enum -> Prisma 500 (Potential) | `certificates.ts:54-55,87-88`, `workOrders.ts:139-142` |
| FUN-23f | Low | WO stat cards vs list scope differ for non-admins (inactive-facility assignments, OPEN+ON_HOLD vs OPEN filter); a stats error blanks the list | `workOrders.ts:162-173` vs `:784-806`; `WorkOrders.tsx:149-162` |
| FUN-23g | Low | No list keeps filters/page in the URL; no search debounce; Personnel search placeholder promises email search but filters `name` only | `SearchInput.tsx`, `Personnel.tsx:214-218` |
| FUN-23h | Low | Admin tenant selector shows at most 100 tenants (no next page) | `AdminScopeSelector.tsx:12`, `admin.ts:134` |
| FUN-23i | Low | Dead `limit: 500` param sent to inventory (backend ignores) | `MaterialRequests.tsx:91` etc. |

Sub-audit result worth recording: frontend and backend agree on `page/limit/search/status/facilityId` names for all audited lists; no param-name mismatch was found.

#### FUN-24 - Low - Confirmed [V] - Dead operations
`ON_HOLD` status unreachable (`workOrderService.ts:342`); `GET /facilities` hides archived; 30-s dashboard cache is per-process (`config/cache.ts`), so two API replicas show different KPIs for up to 30 s (Potential).

### 2.2 i18n findings (FUN-I18N) - [S unless marked]

| Id | Sev | Class | Finding / evidence | Fix / test |
|---|---|---|---|---|
| FUN-I18N-01 | Medium | Confirmed [S, re-checked] | `surveys.selectFacilityHint` carries a literal `{{facility}}` in tr, de, ja, ru, ar but the English string has none; `SurveyCreate.tsx:618` passes no variable, so users read "...bir {{facility}} secin". Verified in `tr.json`/`de.json` | Remove placeholder; add `{{var}}` set-equality check to `__tests__/i18n-parity.test.ts` |
| FUN-I18N-02 | Medium | Confirmed | In-app notification title/message are server-written English rendered raw (`NotificationBell.tsx:362-365`; `utils/notifications.ts:243,256,380,393`, `workOrderScheduler.ts:115` uses `toLocaleDateString('en-US')`) | map `type`+metadata to `notifications.*` keys client-side; `NotificationBell.test.tsx` |
| FUN-I18N-03 | Medium | Confirmed | All ~30 email templates English-only, `<html lang="en">` (`templates/emailTemplates.ts:94`), `en-US` formatting (`emailService.ts:124,215`), no per-user locale column | add `User.locale`; localize security emails first; `emailTemplates.security.test.ts` |
| FUN-I18N-04 | High | Confirmed [V] | Report PDF/CSV export hard-codes `tr-TR` and `TRY` (`services/reporting/reportExporter.ts:78,221,327-338`; `routes/reports.ts:~545` header date `tr-TR`) | pass tenant locale/currency; `reportExporter.test.ts` |
| FUN-I18N-05 | Medium | Confirmed | Number/date/currency formatting bypasses `lib/format.ts`/`dateLocale.ts`: hard `en-US` (`StatCard.tsx:42`, `ui/card.tsx:209`), hard `$` (`WorkOrderTimer.tsx`, `PredictiveWidgets.tsx:160`, `PurchaseOrderCreate.tsx:386,416` although PO has `currency`), no-arg `toLocale*String` (`WorkOrderCreateModal.tsx:343`, `Settings.tsx:925,962`, `Reports.tsx:243`, `Compliance.tsx:287`), date-fns `format` without locale (`MyAccount.tsx:310`, `FacilityDetail.tsx:597`, `ComplianceDetail.tsx:554`) | route through `formatNumber/formatCurrency/formatDateTime`; `lib/format.test.ts` |
| FUN-I18N-06 | Medium | Confirmed | Turkish "survey": `Anket` (questionnaire) in `nav.surveys`, `surveys.create`, `surveys.surveyType`, `surveys.deleteTitle` vs `Sorvey` in `surveys.title`/`surveys.type` | pick one maritime term |
| FUN-I18N-07 | Low | Confirmed | tr.json: `auth.exitImpersonation` "Taklit Cik" (should be "Taklitten Cik"), `status.CANCELLED` "Iptal" equals the Cancel button (vs `workOrders.cancelled` "Iptal Edildi"), `workOrders.waitingSince` "Bekleme suresi" (duration, not "since"), `common.resetToDefault` "Varsayilan Sifirla", Sifre (64x) vs Parola (8x), inventory mixes Ogeler/Malzeme/Kayit, `dashboard.slaBreachRisk` "SLA Risk" drops "breach", `status.DUE_SOON` vs `UPCOMING` near-identical, `workOrders.applyBom` leaves "BOM". CMMS terms (is emri, bakim, yedek parca, planli bakim) and formal register are correct; login/dashboard/work-order strings otherwise good | edit tr.json |
| FUN-I18N-08 | Low | Confirmed | ru/ar plural categories missing (only 3 plural pairs vs 62 `{{count}}` strings); `personnel.capacity.available` shows singular for 2-99 in ar | add `_few/_many` (ru), `_zero/_two/_few/_many` (ar) |
| FUN-I18N-09 | Low | Confirmed | ~20 hard-coded English toasts in `PhotoUploader.tsx:63-117`, `WorkOrderCreateModal.tsx:271`, `BrandingSettings.tsx`, `ApiIntegrationsSettings.tsx` | use `t()` |
| FUN-I18N-10 | Medium | Confirmed | Backend error text replaced by `errors.<CODE>` or generic message for non-English UI (`services/client.ts:286`); only 38 `errors.*` codes vs ~362 backend `code:` literals; `{error: 'string'}` shaped errors (`workOrders.ts:86-95`) pass through English; `WorkOrderDetail.tsx:98,112,122,152` read `error.response.data.error.message` which is a string on many routes | add missing codes; normalise error shape (CLAUDE.md contract) |
| FUN-I18N-11 | Low | Confirmed | RTL: 335 physical `ml-/pl-/left-/text-left` vs 66 logical classes; `SearchInput.tsx:14-23` icon overlaps text in ar | logical classes; `__tests__/rtl-core-flows.test.tsx` |

i18n facts: 11 locales x 3104 keys, no missing/extra keys vs `en.json`; 63 of 455 `admin.*` strings are English in 9 locales (platform-admin only; tr translated); `mobile/native-locales` 4 keys x 11 at parity; language choice persists in `localStorage` only (not per user/device); `dir`/`lang` set on change.

---

### 2.3 Integration findings (INT) - [S unless marked]; integrations audit was static, nothing run

| Id | Sev | Class | Finding / evidence | Smallest fix / test |
|---|---|---|---|---|
| INT-01 | High | Confirmed [V] | **Outbound webhooks never fire.** `dispatchWebhook` (`services/webhookService.ts:92`) has no production caller (grep). Admins can create subscriptions, ping and test, but none of the 17 advertised events is emitted | Call `dispatchWebhook` after commit in WO/maintenance/inventory/certificate services, or remove the feature + UI. `services/webhookService.test.ts` |
| INT-02 | High | Confirmed [V] | **Inbound integration webhook is blocked by CSRF.** `POST /api/v1/integrations/webhook/receive` (`integrations.ts:282`) is not in `CSRF_EXEMPT_ROUTES` (`middleware/csrf.ts:22-42`) and the external-API exemption is only `/api/external` (`:146`); a sender with only `X-Neryth-Signature` gets 403 "CSRF token missing". Header comment (`integrations.ts:4-8`) documents wrong paths | add both receive paths to the exempt set; `middleware/csrf.test.ts`, `routes/integrations.test.ts` |
| INT-03 | High | Confirmed | **HMAC is computed over `JSON.stringify(req.body)`** (`integrations.ts:334-337`) after `sanitizeInput` rewrote the body (`<`/`>`, trims, `../`, keys; `middleware/sanitize.ts:144-175`), so a sender signing its raw bytes only validates when the payload is already canonical | capture raw bytes (`express.json({verify})` for this path) and HMAC them |
| INT-04 | High | Confirmed | **Inbound `CREATE_WORK_ORDER` is not idempotent** (`integrations.ts:374-433`): replay key consumed before processing, so a post-key failure turns the sender's retry into 409 and the WO is lost; WO and mapping are two calls, mapping unique `(integrationId, externalWOId)` (`schema.prisma:2881`) so a retry duplicates the WO then 500s; missing `externalWOId` falls back to `EXT-${Date.now()}`; `timestamp` optional and key TTL 10 min => captured body replayable; `priority: data.priority || 'MEDIUM'` unvalidated enum -> Prisma 500 after key consumption; attribution picks oldest ADMIN without `isActive/deletedAt` filter (`:402`); facility `isActive` unchecked | look up mapping first and return the existing WO; create both in one transaction; require `timestamp`; validate priority; delete the replay key on failure. `routes/integrations.test.ts` |
| INT-05 | High | Confirmed [V] | **Turnstile verify has no timeout** (`services/turnstileService.ts:79` `fetch` without signal) in tenant login (`routes/auth.ts:262`), registration and admin login; fails closed but a slow Cloudflare hangs login | `signal: AbortSignal.timeout(5000)`; `services/turnstileService.test.ts` |
| INT-06 | Medium | Confirmed | Zapier base URL default `https://api.neryth.io/api/external` (`zapier-integration/authentication.js:43`) but Caddy serves only `app.`/`www.`/`*.APP_DOMAIN` (neryth.com); README lists triggers/actions `index.js` does not register | default to `https://app.neryth.com/api/external`; fix README |
| INT-07 | Medium | Confirmed | SQL-injection heuristic rejects normal text: `;\s*(DROP|DELETE|INSERT|UPDATE|ALTER|CREATE|EXEC)` and `ALTER TABLE` in any JSON body return 400 (`middleware/sanitize.ts:50-56,205-219`); a WO description "Replace seal; update logbook" fails; XSS stripping rewrites stored `<`/`>` | skip heuristic on `/api/external` and receive route; `middleware/sanitize.test.ts` |
| INT-08 | Medium | Confirmed | Zapier idempotency-key field accepts 1-200 any chars (`actions.js:20`), backend only `[A-Za-z0-9._:-]` (`externalApi.ts:56-61`): misleading `IDEMPOTENCY_KEY_REQUIRED` 400; user-typed static key collapses all runs | hash the key in the connector |
| INT-09 | Medium | Confirmed | Logged `Error` objects serialise to `{}`: redaction walks `Object.entries` (`config/logger.ts:46-69`), `Object.entries(new Error())` is empty, so every `logger.error('...', { error })` (e.g. `jobQueue.ts:61`, `webhooks.ts:179`, `externalApi.ts:272`) loses message/stack; provider failures are invisible | handle `instanceof Error` in `redactValue`; `config/logger.test.ts` |
| INT-10 | Medium | Confirmed | Ollama embeddings broken: `aiProviderService.ts:892,901` build embeddings with the LLM class `Ollama` cast to `Embeddings` (no `embedQuery/embedDocuments`); `config/aiConfig.ts:291-300` allows anthropic/ollama without an OpenAI key | use `OllamaEmbeddings` |
| INT-11 | Medium | Potential | Redis replay check can hang: `queues/index.ts:9-10` `maxRetriesPerRequest: null`; `integrations.ts:44-51` awaits `redis.set` inside a try that only handles rejection. Test: start API, `docker pause` redis, POST a signed receive | command timeout / `Promise.race` to in-memory fallback |
| INT-12 | Medium | Design gap | Outbound delivery semantics (matter once INT-01 is fixed): `failCount` per attempt not per delivery and non-atomic (`webhookService.ts:129-153`), 5 s/30 s/120 s retry window, dead-letter queue has no consumer (pg-boss expires 14 d), `deliveryIdentity` collides for repeated `*.updated`, retries reuse delivery id with new timestamp, `decryptSecret` outside try (`:169`), `retryLimit: 0`, enqueue not transactional and silently dropped when pg-boss is null (`jobQueue.ts:280-283`), single AES key with no rotation | redesign before enabling |
| INT-13 | Medium | Confirmed | Webhook CRUD: creation ping carries no signature/timestamp/id (`webhooks.ts:129-139`); `PUT` uses `validatePublicUrl` allowing `http:` while delivery requires https (`:212`, `safeOutboundRequest.ts:57`) -> http subscription accepted, every event dead-letters, auto-disables; no secret rotation | validate https on PUT; add rotate |
| INT-14 | Medium | Potential | One bad event rejects a whole SendGrid batch: `sendgridEventWebhookService.ts:128-137,174-175` throw on unmapped types or odd `smtp-id`; route returns 400 for up to 100 events (`routes/sendgridEventWebhook.ts:80-91`). Test: POST a signed batch of one `open` + one bounce | skip+count unknown events, 204 |
| INT-15 | Medium | Design gap | Silent degradation: pg-boss init failure is swallowed (`jobQueue.ts:86-96`) and disables webhook worker, work-order generation, notification drain, subscription lifecycle and SendGrid sender; `/health/ready` checks only DB + Redis revocation (`coreReadiness.ts:19-26`) and Docker uses `/health/live`; `CUTOVER_WRITE_MODE` defaults to `blocked` in production (`config/cutover.ts:6-8`, shipped in `.env.production.example:17`): `initJobQueue` is skipped (`index.ts:683-689`) and every POST (including provider callbacks) returns 503, signalled only by a warn log | include pg-boss in readiness; fail boot or alert when blocked in production |
| INT-16 | Low | Design gap | Late/absent config checks: AI creds lazy (`aiConfig.ts:151-155`, `.env.production.example:33-34` empty key boots); `SMTP_HOST` enforced only by Compose `:?`, otherwise `jsonTransport` reports "accepted" while sending nothing (`config/email.ts:171,451`); invitation transport profile can leave invitations deferred forever (`tenantAccessInvitationDelivery.ts:741-755`) | validate in `validateConfig` for production |
| INT-17 | Low | Confirmed/Potential | `S3Client` has no timeouts (`storageService.ts:146-154`); Caddy CSP has no bucket host (`Caddyfile:369`) so switching `STORAGE_PROVIDER=s3` would block presigned browser access (inactive today) | set `requestHandler` timeouts; extend CSP |
| INT-18 | Low | Potential | Sentry: `initSentry()` runs after express/routes imports (`index.ts:47`), `sentryRequestHandler` is a no-op (`config/sentry.ts:96-100`), `ignoreErrors: 'Unexpected token'` drops real errors; missing DSN only warns in production (`config/index.ts:218`) | init first; remove ignore |
| INT-19 | Low | Potential | Rate limits: API-key limiter per process, fixed 1 h window, always `Retry-After: 3600` (`middleware/apiKeyAuth.ts:40-83,173`); `generalLimiter` keyed `global:<ip>` 500/15 min (`index.ts:195-199`) so shared Zapier egress IPs share a bucket | use Redis store |
| INT-20 | Low | Design gap | Push is fire-and-forget: `RETRYABLE/REJECTED` results dropped (`mobileDeliveryNotifier.ts:103-117`); readiness needs both APNs and FCM (`mobilePushConfig.ts:182`) though one suffices; push-token encryption key is `JWT_SECRET` (`:82`) so rotating it orphans tokens | persist retry; separate key |
| INT-21 | Low | Design gap | SSE and Socket.IO are in-process with no Redis adapter (`notificationStream.ts:13`, `socket/socketServer.ts`): single replica only; dashboard cache also per-process | add adapter before scaling |
| INT-22 | Low | Confirmed | API/webhook-created work orders insert directly, skipping snapshot columns that `createWorkOrder` fills (`externalApi.ts:246`, `integrations.ts:415` vs `workOrderService.ts:409-452`); `dashboard.ts:532` then shows "Unknown"; `services/ai/ollamaService.ts` dead with no-timeout fetch; `utils/emailVerifier.ts` `dns.resolveMx` has no timeout | call `createWorkOrder` |
| INT-23 | High | Confirmed [V] | Outbound email channel for operational alerts unused (cross-ref FUN-05): SendGrid/SMTP is wired only for invitations, security events, password reset, procurement outbox and feedback | see FUN-05 |

Not wired at all (corrections to CLAUDE.md-style expectations): Paddle (no checkout/webhook/SDK; `services/billing/paddleReadiness.ts` is an evaluator), Backblaze B2 (backup bucket name only), maps/analytics (none), SendGrid HTTP API (SMTP + event webhook only).

---

## 3. Integration matrix (Part 3)

| Integration | Used for | Boot validation (fail fast?) | Timeout | Retry/backoff | Idempotent | Inbound signature / replay | 429 handling | Provider down | Logging | Sandbox/test |
|---|---|---|---|---|---|---|---|---|---|---|
| SendGrid / SMTP (`config/email.ts`) | invites, verification, resets, security, procurement outbox, feedback | sender policy + `SMTP_PASS` required; `SMTP_HOST` Compose-only (INT-16) | 20/20/45 s | 3 attempts on SMTP 4xx only; unknown state not retried | deterministic Message-ID, durable outbox | n/a | 1 s/2 s backoff on 4xx | invitations deferred via outbox; reset is fire-and-forget | domain only, no addresses | `jsonTransport` when no host (reports accepted) |
| SendGrid event webhook (`sendgridEventWebhook.ts`) | delivery/bounce events | key pair both-or-neither at boot | n/a | SendGrid retries on 503 | event-id dedupe | ECDSA P-256 over timestamp+raw body, 300 s window, no nonce | own limiter 240/15 min | 503 transient | hashed ids | none |
| OpenAI / Anthropic / Ollama (`aiConfig.ts`, `aiProviderService.ts`) | RAG chat, embeddings, predictions | kill switch; keys lazy (INT-16) | 30 s / 90 s stream | 3 attempts on 408/409/425/429/5xx | reads | n/a | retried + local token budget | request fails fast | boundary codes | `OPENAI_BASE_URL`; Ollama embeddings broken (INT-10) |
| Sentry (`config/sentry.ts`) | errors | release SHA when DSN set; DSN optional (INT-18) | 2 s flush | SDK | n/a | n/a | SDK | silent | header strip | DSN optional |
| Cloudflare Turnstile (`turnstileService.ts`) | login/register bot check | production needs secret, hostnames, action | **none** (INT-05) | none | n/a | hostname+action checked | `api-error` fails closed | login blocked/hang | logs identifier+IP | bypass only non-production with empty secret |
| Paddle / billing | none wired | readiness evaluator only | n/a | n/a | n/a | no endpoint | n/a | n/a | n/a | env value only |
| S3 / B2 storage (`storageService.ts`) | files; B2 = backup | prod S3 needs https origin and distinct bucket | SDK default (INT-17) | SDK 3 | random keys | n/a | SDK | request fails/hangs | n/a | `S3_ENDPOINT` |
| ClamAV (`clamAvScannerClient.ts`) | upload scan | config bounded, signature age enforced | 3 s connect / 30 s scan | BullMQ 3 + exponential | attempt token | n/a | n/a | scan FAILED -> reconciliation worker | safe codes | container |
| Push APNs/FCM (`mobilePush*`) | field wake-ups | issues computed, not fatal | 3 s / 10 s | none (INT-20) | `eventId` | n/a | surfaced `RETRYABLE`, ignored | best effort | redacted | APNs dev origin |
| External API / Zapier | scoped REST | plan gate at request | n/a | connector `ThrottledError` | `Idempotency-Key` honoured | API-key auth (`gemi_` bearer) | per-key 429 (INT-19) | n/a | n/a | n/a |
| Inbound integration webhook | create WO from external system | n/a | n/a | n/a | broken (INT-04) | HMAC (INT-03) + replay 10 min; **CSRF blocks (INT-02)** | 60/min/IP | hang risk (INT-11) | ok | n/a |
| Outbound webhooks | customer events | needs `SECRET_ENCRYPTION_KEY` | 10 s total, 3 s inactivity | 3 attempts then DLQ | weak (INT-12) | HMAC `sha256=` + timestamp + id; SSRF guard sound | 429 retried | **never triggered (INT-01)** | codes only | `/test`; https + public IP only |
| Redis / BullMQ | queues, replay guard, revocation | probe at boot; absent only warns | probe 3 s | 3 + exponential | n/a | n/a | n/a | async jobs off, request plane degraded | ok | local |
| pg-boss | cron jobs, webhook delivery | init failure swallowed (INT-15) | n/a | `retryLimit: 0` for webhooks | n/a | n/a | n/a | features silently off | hit by INT-09 | n/a |
| SSE / Socket.IO | realtime | n/a | ping 25/60 s | client reconnect | n/a | JWT | n/a | single process only (INT-21) | ok | n/a |

---

## 4. Verified-OK flows (traced, found sound)

- **Material consumption / return <-> inventory** (`workOrderMaterialService.ts:741-930`, `inventoryService.ts:716-750`): idempotency-key command, payload hash, CAS on item version, immutable stock movement, no negative stock, replay returns stored result. Double decrement on retry is prevented.
- **Purchase-order receiving** (`purchaseReceiptService.ts:89-261`): row locks in a stable order, per-line expected received qty and inventory version, over-receipt rejected (`PROCUREMENT_OVER_RECEIPT`), partial receipts move PO to PARTIALLY_RECEIVED, STOCK vs non-stock disposition enforced, idempotent. Durable PO cancel refuses receipt activity (`procurementWorkflowService.ts:1074-1140`).
- **Running-hours entry** (`runningHours.ts:96-145`): counter cannot go backwards, compare-and-set update, facility scope enforced.
- **Plan quotas** (`tenantQuotaService.ts:93-135`, `tenantAccessService.ts:731,1314`): user/facility/storage limits re-checked under tenant row lock at commit time.
- **Registration -> verify-email gating** (`registration.ts`, `auth.ts:1402-1520`): Turnstile, strict body keys, consent versions, token consumed in one locked transaction, expired/unknown tokens share one response, activation requires platform-admin approval.
- **Work-order completion atomicity** (`workOrderService.ts:740-860`): version + status CAS, checklist-complete and active-timer guards, maintenance record created in the same transaction.
- **Maintenance review** (`maintenanceService.ts:395-545`): locks user/facility/assignment/WO, CAS on part version, rejected review corrects next due.
- **Admin plane**: every mutating tenant/user/domain route carries `requireAuditedAdminPermission` + `requireAuditedAdminStepUp` (`admin.ts:691-1723`); no tenant hard-delete route exists.
- **Document/manual availability**: only `CLEAN` documents download (`manuals.ts:888`); UI shows scan status (`Manuals.tsx:167,290`).
- **Facility isolation in dashboard counts**: every count applies `accessibleFacilityIds` and `facility.isActive` (`dashboard.ts:30-190`).
- **Mobile sync** (architecture only): idempotent batches/commands with recovery receipts, per-operation idempotency key; no conflict defects found in code reading, but see section 5 for runtime proof.
- **CSV formula-injection guard** exists (`reportExporter.ts:410`; see FUN-17 for its side effect).
- **i18n structural parity**: 11 locales, zero missing/extra keys, no `t()` key missing from `en.json` (3163 static calls), selector matches files, RTL `dir` set.

Not traced (out of time): checklists templates (`checklists.ts`), `search.ts` facility scoping, shifts/handover details, ranks, branding/custom-domain verification, AI chat/RAG content paths, surveys findings/closure evidence, god-dashboard UI behaviours, mobile client code beyond route list.

---

## 5. What needs a running stack - manual test script

Preconditions: staging stack (never production), seeded tenant with one maritime facility (CERTIFICATES, SURVEYS, FLEET on) and one manufacturing facility, ADMIN + MANAGER (rank `canApprove`) + two TECHNICIANs, redis + pg-boss up.

1. **FUN-02/03 scheduler** (`generatePlannedWorkOrders` via `docker exec ... node -e` or by restarting the API): create a part with `maintenanceIntervalDays=7`, `warningDaysBefore=7`. Run generator -> expect 1 PLANNED WO. Run again -> still 1. Complete the WO (leave maintenance record PENDING) and run -> **expected defect: 2nd WO**. Delete the 2nd WO (UI) and run -> **expected defect: never regenerates**. Deactivate the facility and run -> **expected defect: new WO**. Run two generators in parallel (two `node -e`) -> check duplicates.
2. **FUN-01 SLA**: create an SLA config on a facility, create 3 WOs (no attach UI), open `/sla` and `GET /sla/breaches` -> expect empty forever; complete one WO and query the SLA performance report -> expect no `metSLA`.
3. **FUN-04 certificates**: insert a certificate with `expiryDate = yesterday` via API; list with `status=EXPIRED` -> expect missing until `POST /certificates/check-expiry`; confirm no notification row of type `CERTIFICATE_*` after a day.
4. **FUN-05 notifications**: assign a WO, let one go overdue, drop stock below minimum; inspect SendGrid sandbox/MailHog for emails (expect none) and `notification` rows (in-app only). Toggle prefs through API and confirm no effect.
5. **FUN-10/11 maintenance**: create two records for one part (Jan 10, Feb 1), approve Feb first then Jan -> expect `nextMaintenanceDate` rewinds. Enter `runningHoursReading=99999` and approve -> counter jumps. Delete an APPROVED record as ADMIN -> part dates unchanged.
6. **FUN-12/13 WOs**: consume material on an IN_PROGRESS WO, cancel it as a TECHNICIAN via `curl PATCH /work-orders/:id/status` (expect success despite UI hiding it), try to return material (expect 409).
7. **FUN-07/08 UI**: seed 45 WOs, open Kanban -> counts <= 20; create a DRAFT -> not visible; PO list: go to page 2, type a search with 3 hits -> empty page.
8. **FUN-14 registration**: register twice with same email/different workspace -> expect 500; register with a taken workspace code -> 202 and no email.
9. **FUN-15 gating**: user with current facility = manufacturing opens Certificates with "all facilities"; and with current facility = maritime choose the manufacturing facility in the filter.
10. **INT-02/03/04**: from a shell, sign a body with HMAC and POST to `/api/v1/integrations/webhook/receive` without cookies -> expect 403 CSRF; after exempting, send body containing `<b>` or `;update` to see signature mismatch / 400; resend the same body after forcing a 500 to see 409.
11. **INT-05/11**: block `challenges.cloudflare.com` with the sandbox proxy and POST login -> measure hang; `docker pause redis` then POST signed webhook.
12. **INT-14**: POST a correctly signed SendGrid batch with `[open event, bounce event]`.
13. **INT-15**: boot with the shipped `.env.production.example` and confirm `CUTOVER_WRITE_MODE=blocked`, 503 on POST, pg-boss not started.
14. **FUN-20 time zones**: run `checkMaintenanceNotifications` with `TZ=Europe/Istanbul` and `TZ=Pacific/Auckland` around local midnight and across DST switch; compare `daysUntilDue` with the facility's calendar day.
15. **Offline/mobile**: on the mobile app, queue a WO completion offline, complete the same WO on web, reconnect -> expect conflict surfaced, no duplicate maintenance record; double-submit with the same idempotency key.
16. **FUN-23 lists**: with 120 certificates check the page shows 50 and stats show 120; call `GET /certificates?limit=abc`; paginate WOs while inserting rows with identical priority/dueDate.
17. **i18n**: switch to tr/de/ar and open Surveys > New (placeholder text), a report PDF/CSV with a USD tenant (currency/format), an assigned-WO notification (language).
