# Core CMMS contract matrix — static inventory

Bu tablo yalnız repository içindeki route/consumer/test bağlantısını doğrular;
gerçek PostgreSQL/browser kabul kanıtı yerine geçmez. `PARTIAL` satırlar
uygulamayı yeniden yazmadan sonraki acceptance görevlerine taşınan açıkları
gösterir.

| Module | Backend route | Frontend consumer | Role floor | Feature gate | Facility requirement | Audit/transition contract | Test surface | Status |
|---|---|---|---|---|---|---|---|---|
| Onboarding/facility setup | `backend/src/routes/registration.ts,backend/src/routes/facilities.ts` | `frontend/src/pages/Onboarding.tsx,frontend/src/pages/Facilities.tsx` | ADMIN | sector/facility | company + facility create | audit + active state | `backend/src/routes/facilities.test.ts` | IMPLEMENTED |
| Systems/assets | `backend/src/routes/systems.ts,backend/src/routes/fleet.ts` | `frontend/src/pages/Facilities.tsx,frontend/src/pages/FleetDashboard.tsx` | MANAGER | sector | facility | audit + CRUD | `backend/src/routes/systems.test.ts` | IMPLEMENTED |
| Work orders | `backend/src/routes/workOrders.ts` | `frontend/src/pages/WorkOrders.tsx,frontend/src/pages/WorkOrderDetail.tsx` | REQUESTER | sector | assigned facility | transition/version/audit | `backend/src/routes/workOrders.test.ts,frontend/src/pages/WorkOrders.test.tsx` | IMPLEMENTED |
| PM/maintenance | `backend/src/routes/maintenance.ts,backend/src/routes/pmThresholds.ts` | `frontend/src/pages/Maintenance.tsx` | MANAGER | sector | facility | schedule transition/audit | `backend/src/routes/maintenance.test.ts` | PARTIAL |
| Checklists | `backend/src/routes/checklists.ts` | `frontend/src/pages/Checklists.tsx` | TECHNICIAN | sector | facility + WO | completion/version | `frontend/src/pages/Checklists.test.tsx` | IMPLEMENTED |
| Time entries | `backend/src/routes/timeEntries.ts` | `frontend/src/pages/WorkOrderDetail.tsx` | TECHNICIAN | sector | facility + WO | active timer race | `backend/src/routes/timeEntries.ts` | PARTIAL |
| QR | `backend/src/routes/qrCodes.ts,backend/src/routes/scan.ts` | `frontend/src/pages/ScanRedirect.tsx` | VIEWER | sector | authorized facility | signed entity navigation | `backend/src/routes/qrCodes.test.ts` | IMPLEMENTED |
| Inventory/parts/BOM | `backend/src/routes/inventory.ts,backend/src/routes/parts.ts,backend/src/routes/bom.ts` | `frontend/src/pages/Inventory.tsx` | MANAGER | sector | facility warehouse | immutable ledger/version | `backend/src/routes/inventory.test.ts` | IMPLEMENTED |
| Suppliers/procurement | `backend/src/routes/suppliers.ts,backend/src/routes/materialRequests.ts,backend/src/routes/purchaseOrders.ts` | `frontend/src/pages/Suppliers.tsx,frontend/src/pages/MaterialRequests.tsx,frontend/src/pages/PurchaseOrders.tsx` | MANAGER | sector | facility warehouse | approval/receipt transition | `frontend/src/pages/PurchaseOrders.test.tsx` | PARTIAL |
| Manuals/documents | `backend/src/routes/manuals.ts,backend/src/routes/documents.ts` | `frontend/src/pages/Manuals.tsx` | VIEWER | sector | facility | revision/RAG state | `backend/src/routes/documents.test.ts` | IMPLEMENTED |
| Certificates | `backend/src/routes/certificates.ts` | `frontend/src/pages/Certificates.tsx,frontend/src/pages/CertificateDetail.tsx` | MANAGER | sector | facility | expiry/lineage | `frontend/src/pages/CertificateCreate.test.tsx` | PARTIAL |
| Surveys/compliance | `backend/src/routes/surveys.ts,backend/src/routes/compliance.ts` | `frontend/src/pages/Surveys.tsx,frontend/src/pages/Compliance.tsx` | MANAGER | sector | facility | finding/closure evidence | `frontend/src/pages/Surveys.test.tsx` | PARTIAL |
| SLA | `backend/src/routes/sla.ts` | `frontend/src/pages/SLAs.tsx` | MANAGER | sector | facility | escalation transition | `backend/src/routes/sla.test.ts` | IMPLEMENTED |
| Notifications | `backend/src/routes/notifications.ts,backend/src/routes/notificationPreferences.ts` | `frontend/src/components/NotificationBell.tsx` | REQUESTER | none | company + facility + user | preference/security event | `backend/src/routes/notifications.emailReconciliation.test.ts` | PARTIAL |
| Reports/exports | `backend/src/routes/reports.ts` | `frontend/src/pages/Reports.tsx` | VIEWER | plan/sector | facility | snapshot authorization | `frontend/src/pages/Reports.test.tsx` | PARTIAL |
| AI/RAG | `backend/src/routes/ai.ts` | `frontend/src/components/chat/ChatPanel.tsx` | VIEWER | sector/AI gate | facility for evidence chat | citation/abstention | `backend/src/services/ai/chatService.test.ts` | PARTIAL |
| Identity/personnel | `backend/src/routes/personnel.ts,backend/src/routes/tenantAccess.ts` | `frontend/src/pages/Personnel.tsx,frontend/src/pages/AccessManagement.tsx` | ADMIN | none | company + assigned facilities | invite/revoke/audit | `backend/src/routes/personnel.test.ts` | IMPLEMENTED |
| Offline web/native boundary | `frontend/src/db/offlinePolicy.ts` | `frontend/src/components/OfflineBanner.tsx` | authenticated | platform | principal snapshot | `ONLINE_REQUIRED`/native sync | `frontend/src/db/offlinePolicy.test.ts` | IMPLEMENTED |

## Static interpretation

- `IMPLEMENTED` means route, consumer, role/facility contract and a named test
  surface are present; it does not mean live acceptance is complete.
- `PARTIAL` means at least one race, integration, evidence or lifecycle gate is
  explicitly pending. Automatic billing/payment, paywall, WhatsApp, sensor/edge,
  external telemetry/telemetry processing and OCR remain out of scope.
