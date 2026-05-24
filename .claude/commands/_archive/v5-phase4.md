# /v5-phase4 — Backend Guards + Checklist + SLA + Common Features

## Objective
Implement backend route protection, new modules (checklist builder, SLA), and common features (email, QR, export, audit).

## Tasks

### 4.1 Backend Route Guards
Apply checkFeature middleware to:
- fleet.ts → checkFeature('fleet')
- certificates.ts → checkFeature('certificates')
- surveys.ts → checkFeature('surveys')
- compliance.ts → checkFeature('compliance')
- ranks.ts → checkFeature('ranks')
- runningHours.ts → checkFeature('runningHours')
- bom.ts → checkFeature('bom')
- sla.ts → checkFeature('sla')
- checklists.ts → checkFeature('checklistBuilder')

### 4.2 Checklist Builder
- New: `backend/src/routes/checklists.ts`
- CRUD: template create/edit/delete
- Instance create (linked to WO)
- Field types: checkbox, number, select, text, photo, signature, datetime, reading
- Sector preset templates seeded on registration

### 4.3 SLA System
- New: `backend/src/routes/sla.ts`
- SLA config CRUD (priority-based targets)
- Status calculation (response/resolution time)
- BullMQ escalation job (every 15 min)
- Escalation: 75% → warning, 100% → escalation, 150% → critical

### 4.4 Email Notification System
- Generalize maritime email system for all sectors
- 12 email types (see V5 plan section 4.1)
- BullMQ async queue with retry
- Template system with i18n support

### 4.5 QR Code System
- QR generation per equipment (qrcode.react)
- QR scan → equipment detail page
- Quick WO from QR scan
- Guest/tenant QR for hospitality/property

### 4.6 Export System
- PDF: reports, certificates, WO detail
- CSV: WO list, inventory, cost data
- Excel: detailed inventory, cost analysis

### 4.7 Audit Trail
- Log all critical operations (who, when, what, before/after)
- Immutable: no UPDATE/DELETE on audit table
- Admin viewable

### 4.8 Manual Counter Validation
- Running hours: new value >= previous value
- Delta calculation: automatic
- KM/counter-based PM trigger: threshold reached → auto WO

## Acceptance Criteria
- [ ] Default sector: /api/certificates → 403
- [ ] Maritime sector: /api/certificates → 200
- [ ] Checklist CRUD works, all 8 field types
- [ ] SLA escalation fires on schedule
- [ ] Email notifications sent for WO assign, SLA breach
- [ ] QR scan opens correct equipment
- [ ] PDF/CSV/Excel export works
- [ ] Audit trail immutable
- [ ] Counter validation blocks decrease
- [ ] Counter PM trigger creates WO
