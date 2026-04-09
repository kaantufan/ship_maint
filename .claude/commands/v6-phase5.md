# V6 Phase 5: Communication & Notification System

## Phase Objective
Complete **email notifications, in-app alerts, and webhook system** for real-time communication. All notifications are facility-scoped (users only see alerts for assigned facilities).

---

## Tasks

### Task 1: Email Templates (12 Types)
**Files:** `backend/src/templates/emailTemplates.ts`, `backend/src/services/emailService.ts`

Create 12 email templates (HTML + plain text). Each template uses sector-specific terminology (from `useTerminology` hook concept):

1. **Welcome Email** (on account creation)
   - Subject: "Neryth'e Hoşgeldiniz"
   - Body: Welcome, company name, next step link, support email

2. **Email Verification** (on registration)
   - Subject: "E-posta Adresinizi Doğrulayın"
   - Body: 6-digit code (or link), 15-min expiry, resend link

3. **Password Reset** (on forgot password)
   - Subject: "Şifre Sıfırlama İsteği"
   - Body: Reset link, 1-hour expiry, "If you didn't request this..."

4. **Work Order Assigned** (when assigned to technician)
   - Subject: "[Sector Terminology] Atandı: {WOTitle}"
   - Body: WO details, due date, equipment, checklist (if applicable), action link

5. **Work Order Completed** (when marked complete)
   - Subject: "[Sector Terminology] Tamamlandı: {WOTitle}"
   - Body: Completion summary, technician name, cost (if applicable), duration, next scheduled (if applicable)

6. **SLA Warning** (at 75% escalation level)
   - Subject: "SLA Uyarısı: {WOTitle} Yaklaşıyor"
   - Body: Time remaining, priority escalated, assign link

7. **SLA Breach** (at 100% or 150% escalation level)
   - Subject: "SLA İhlali: {WOTitle} GECIKMIŞ"
   - Body: Time overdue, escalation level, manager assignment info, action link

8. **Certificate Expiring** (7 days before expiry)
   - Subject: "Sertifika Süresi Doluyor: {CertName}"
   - Body: Certificate details, expiry date, renewal instructions, action link

9. **Low Stock Alert** (inventory < threshold)
   - Subject: "Düşük Stok Uyarısı: {PartName}"
   - Body: Current quantity, min threshold, reorder suggestions, action link

10. **Maintenance Reminder** (PM due soon)
    - Subject: "[Sector Terminology] Hatırlatması: {MaintenanceName}"
    - Body: Equipment details, reason (hours/km/days due), schedule link, action link

11. **Scheduled Report** (daily/weekly/monthly digest)
    - Subject: "Haftalık Özet: {CompanyName}"
    - Body: Stats (WOs completed, team performance, assets, incidents), link to dashboard

12. **Counter Threshold Reached** (running hours/km limit reached)
    - Subject: "Bakım Limiti Ulaşıldı: {Equipment}"
    - Body: Equipment details, current reading, threshold, [Sector Terminology] created, action link

**Template structure:**
```typescript
export interface EmailTemplate {
  templateId: string;
  subject: (data: any) => string;        // Dynamic subject
  htmlBody: (data: any) => string;       // Dynamic HTML
  plainText: (data: any) => string;      // Plain text version
  tags: string[];                        // For email service filtering
}

// Example usage:
await emailService.send({
  to: technician.email,
  template: 'WORK_ORDER_ASSIGNED',
  data: { woTitle, dueDate, equipment, checklistUrl },
});
```

**Verify:** All 12 templates render with correct variables, HTML valid, plain text readable.

---

### Task 2: In-App Notifications (Real-Time)
**Files:** `backend/src/services/notificationService.ts`, `frontend/src/context/NotificationContext.tsx`, `frontend/src/components/NotificationCenter.tsx`

**Backend notification storage:**
- `Notification` table: id, userId, facilityId, type, title, message, actionUrl, read, createdAt
- `NotificationPreference` table: id, userId, channel (EMAIL, IN_APP, PUSH), enabled, types (JSON array)

**Real-time delivery:** Use WebSocket or Server-Sent Events (SSE)
- Option A (WebSocket): Socket.IO integration, room per user, facility-scoped
- Option B (SSE): `GET /notifications/stream` (simpler, HTTP-only)

Frontend:
- NotificationContext: stores unread notifications, auto-connects to WebSocket/SSE
- Notification badge: header shows unread count (e.g., "3")
- NotificationCenter component: dropdown modal showing last 20 notifications
- Each notification: title, message, timestamp, action button (if applicable), mark as read on click
- Real-time: new notifications appear instantly in badge + list
- Clearing: "Mark all as read" button, delete individual notifications

**Notification types (matching email templates):**
- WO_ASSIGNED, WO_COMPLETED, SLA_WARNING, SLA_BREACH
- CERTIFICATE_EXPIRING, LOW_STOCK, MAINTENANCE_REMINDER, COUNTER_THRESHOLD
- WELCOME, APPROVAL_REQUESTED (manager notified of pending WO approval)

**Facility-scoping:**
- User only receives notifications for assigned facilities
- When switching facilities → filter notifications to current facility

**Verify:** Trigger notification → appears in UI instantly, unread badge updates, click to read → mark as read.

---

### Task 3: Notification Preferences
**Files:** `frontend/src/pages/NotificationSettings.tsx`, `backend/src/routes/notifications.ts`

Page: User can configure per-notification-type + per-channel:

```
Notification Type       | Email | In-App | Push
------------------------|-------|--------|------
Work Order Assigned     |  [x]  |  [x]   |  [ ]
Work Order Completed    |  [ ]  |  [x]   |  [ ]
SLA Warning             |  [x]  |  [x]   |  [x]
SLA Breach              |  [x]  |  [x]   |  [x]
Certificate Expiring    |  [x]  |  [ ]   |  [ ]
Low Stock Alert         |  [ ]  |  [x]   |  [ ]
...
```

- Checkboxes: enable/disable per channel per type
- "Save Preferences" button
- Default: all channels enabled for critical types (SLA, BREACH), email off for non-critical

Endpoint:
- PUT `/notifications/preferences` — update user preferences
- GET `/notifications/preferences` — retrieve current settings

**Verify:** Save preferences → receive only configured notifications via configured channels.

---

### Task 4: Webhook Outgoing (Event-Driven)
**Files:** `backend/src/services/webhookService.ts`, `backend/src/routes/webhooks.ts`, `backend/src/jobs/webhookDelivery.ts`

**Admin configures outgoing webhooks:**
- Webhook URL (e.g., "https://external-system.com/api/hooks/neryth")
- Events to subscribe to: WO_CREATED, WO_COMPLETED, WO_ASSIGNED, SLA_BREACH, CERTIFICATE_EXPIRING, etc.
- Custom headers (e.g., API key)
- Facility scoped (each facility can have different webhooks)
- Enabled/disabled toggle

**Webhook payload (signed):**
```json
{
  "event": "WO_COMPLETED",
  "facilityId": "fac_123",
  "timestamp": "2024-04-09T14:30:00Z",
  "data": {
    "workOrderId": "wo_456",
    "title": "Engine Check",
    "status": "COMPLETED",
    "completedAt": "2024-04-09T14:25:00Z",
    "completedBy": "tech_789"
  },
  "signature": "sha256=HMAC_SIGNATURE_HERE"
}
```

**HMAC signing:**
- Use webhook secret (generated on creation, shown once to admin)
- Signature: `HMAC-SHA256(payload, secret)`
- Header: `X-Neryth-Signature: sha256=...`

**Delivery:**
- BullMQ job queue for async delivery
- Retry logic: 3 attempts (exponential backoff: 1min, 5min, 15min)
- Timeout: 10 seconds per attempt
- After 5 consecutive failures: auto-disable webhook + notify admin
- Log all deliveries (success/failure, timestamp, response code)

**Webhook management routes:**
- POST `/facilities/{fId}/webhooks` — create webhook
- GET `/facilities/{fId}/webhooks` — list webhooks
- PUT `/webhooks/{whId}` — update webhook
- DELETE `/webhooks/{whId}` — delete webhook
- GET `/webhooks/{whId}/logs` — view delivery logs (last 100)

Database:
- `Webhook`: id, facilityId, url, events (JSON), secret, headers (JSON), enabled, createdAt, lastDeliveredAt
- `WebhookDelivery`: id, webhookId, event, payload, status (SUCCESS/FAILED), responseCode, responseBody, deliveredAt, attemptNumber

**Verify:** Create webhook → trigger event → payload delivered with HMAC signature → logs recorded.

---

### Task 5: Webhook Incoming (Accept External Events)
**Files:** `backend/src/routes/webhooks.ts`, `backend/src/services/externalIntegrationService.ts`

**Endpoint:** POST `/integrations/webhooks/receive`

Purpose: Other systems (ERP, CMMS, asset tracking) can create WOs in Neryth.

**Incoming payload format:**
```json
{
  "facilityId": "fac_123",
  "externalSystemId": "erp_789",
  "timestamp": "2024-04-09T14:30:00Z",
  "action": "CREATE_WORK_ORDER",
  "data": {
    "externalWOId": "ext_wo_555",
    "title": "Hydraulic system repair",
    "description": "Pressure leak detected",
    "equipmentId": "asset_123",
    "priority": "HIGH",
    "maintenanceType": "BREAKDOWN",
    "dueDate": "2024-04-10T08:00:00Z"
  },
  "signature": "sha256=HMAC_SIGNATURE_HERE"
}
```

**Validation:**
- HMAC verification (using integration secret)
- Facility must exist
- Equipment must exist in facility
- Maintenance type must exist

**Processing:**
- Create WO in Neryth with `externalId` = externalWOId (for sync tracking)
- Return WO ID to caller
- Log integration event (for audit)

**Error responses:**
```json
{ "error": "INVALID_SIGNATURE", "message": "Webhook signature verification failed" }
{ "error": "FACILITY_NOT_FOUND", "message": "Facility does not exist" }
{ "error": "EQUIPMENT_NOT_FOUND", "message": "Equipment not found in this facility" }
```

Database:
- `ExternalIntegration`: id, facilityId, systemName, secret, enabled, createdAt
- `ExternalWorkOrderMapping`: id, facilityId, neryathWOId, externalSystemId, externalWOId, lastSyncedAt

**Routes:**
- POST `/facilities/{fId}/integrations` — register external system
- GET `/facilities/{fId}/integrations` — list integrations
- PUT `/integrations/{intId}` — update integration
- DELETE `/integrations/{intId}` — delete integration

**Verify:** Send valid incoming webhook → WO created in Neryth with externalId. Invalid signature → 403 Forbidden.

---

### Task 6: Facility-Scoped Notifications
**Files:** All notification services

Rules:
- User only receives notifications for assigned facilities
- When user logs in → notifications filtered to assigned facilities
- When user switches facility → notification list updates
- Webhook outgoing: only includes events for subscribed facility
- Webhook incoming: validates facility access

**Verify:** Non-admin user assigned to Facility A → no notifications from Facility B. Admin → sees all facilities.

---

## Verification Steps

1. **Email Templates:** Create WO → assigned to technician → email sent with correct template ✓
2. **In-App Notifications:** Trigger notification → appears in UI in <1 second → unread badge updates ✓
3. **Notification Center:** Click dropdown → see last 20 notifications → click to mark read ✓
4. **Preferences:** Update settings → receive only configured notifications ✓
5. **Webhook Outgoing:** Create webhook → trigger WO_COMPLETED → verify payload + HMAC signature in external log ✓
6. **Webhook Retry:** Webhook URL returns 500 → auto-retry 3 times with backoff ✓
7. **Webhook Incoming:** Send valid incoming webhook → WO created in Neryth ✓
8. **Invalid Signature:** Send webhook with bad signature → 403 Forbidden ✓
9. **Facility Scoping:** User assigned to Facility A → notifications only from Facility A ✓
10. **Email + In-App:** Create WO → both email sent AND in-app notification created ✓

---

## Critical Notes

- **HMAC security:** Use library (e.g., `crypto` Node.js module) for signing, never custom crypto
- **Email deliverability:** Use professional service (SendGrid, AWS SES, etc.) for production
- **Real-time:** WebSocket better than SSE for user experience (bi-directional)
- **Facility isolation:** ALL notification queries must include facilityId in WHERE clause
- **Rate limiting:** Webhook delivery queue to prevent flooding external systems
- **Audit trail:** Log all webhook attempts (success/failure) for troubleshooting

---

## Gate
After completion, run `/quality-gate` before shipping for user testing.
