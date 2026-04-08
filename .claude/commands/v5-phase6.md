# /v5-phase6 — Reporting + Webhook + API Gateway

## Objective
Implement reporting engine, webhook system, and external API gateway.

## Tasks

### 6.1 Report Engine
- New: `backend/src/services/reportService.ts`
- Report types: WO Summary, Cost Analysis, MTBF/MTTR, Compliance Status, Inventory
- Export: PDF (PDFKit or @react-pdf), CSV (json2csv), Excel (ExcelJS)
- Scheduled delivery: BullMQ cron + email attachment
- Large reports: queue processing, email when done

### 6.2 Webhook System
- New: `backend/src/services/webhookService.ts`
- Outgoing: register URL + event type + secret
- Events: wo.created, wo.completed, wo.escalated, maintenance.overdue, certificate.expiring, sla.breached
- HMAC signature for security
- Retry: 3x exponential backoff
- SSRF prevention: reject private IPs

### 6.3 API Gateway
- New: `backend/src/routes/apiGateway.ts`
- Tenant-scoped API key generation/revocation
- Separate rate limiting from UI
- Incoming webhook: POST /api/v1/webhook/wo → auto WO creation
- Input validation on all incoming data

## Acceptance Criteria
- [ ] At least 3 report types working with PDF export
- [ ] Webhook outgoing: test endpoint receives correct payload + HMAC
- [ ] Webhook retry: 3 failures → stopped
- [ ] Private IP webhook → rejected (SSRF)
- [ ] API key: CRUD + tenant-scoped
- [ ] Incoming webhook creates WO
- [ ] Large report (10k records) doesn't timeout
