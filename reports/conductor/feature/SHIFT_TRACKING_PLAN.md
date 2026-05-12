# Vardiya Takibi (Shift Tracking) — Master Plan

> Bu doküman her feature_scout run'da iterative güncellenir.
>
> **Son güncelleme**: 2026-05-13T02:30:00+03:00
> **İterasyon**: V0 → V1 (initial spec)
> **Track**: feature_scout (Layer 3 Conductor seed feature)
> **Status**: Spec ready, Kaan onayı bekliyor (`fs-shift-v1-timing`)

---

## Felsefe

Vardiya Takibi, Neryth'in tek başına shift-tracking SaaS olmasına gerek olmadan **maintenance ile entegre vardiya yönetimi** sunar. Saha teknisyeni clock-in yaptığında otomatik olarak "Bu vardiyada bana atanmış WO'lar" listesi açılır; vardiya kapanışında handover not zorunlu olur ve sonraki vardiya teknisyeni bunu inbox'ında görür.

**Anti-bloat**:
- Neryth shift-tracking SaaS'i değil — When I Work / Deputy değiliz. Vardiya = bakım penceresi.
- Her özelliğin maintenance bağlamı olmak zorunda — saf HR shift yönetimi V3+ ertelenir.
- KVKK + SGK + STCW uyumu V1'den itibaren zorunlu (TR yasal gri alan kabul edilmez).

---

## Mevcut Neryth Primitive'leri

V1 için yeniden kullanılacak:
- **User** (Personnel) — kullanıcı kimliği, rol (RBAC)
- **Facility** — tesis (vardiya facility-level)
- **Company** — tenant izolasyon (tenantPrisma extension)
- **WorkOrder** — vardiya-WO binding (V2'de auto-assignment)
- **AuditLog** — vardiya değişikliklerinin audit trail
- **Notification** — push notification (mola hatırlatma, overtime alarm)

V1 için yeni:
- 6 Prisma model (aşağıda)
- 4 service (ShiftService, ShiftAssignmentService, HandoverService, OvertimeDetectionService)
- 6 route grubu (REST + WebSocket clock-in)
- Mobile + Desktop UI

---

## Schema Önerisi (Prisma)

```prisma
// ============================================
// VARDİYA TAKİBİ (Shift Management)
// ============================================

enum ShiftStatus {
  SCHEDULED      // Planlandı, henüz başlamadı
  ACTIVE         // Clock-in yapıldı, devam ediyor
  COMPLETED      // Clock-out yapıldı
  MISSED         // Kullanıcı clock-in yapmadı
  CANCELLED      // Manager iptal etti
}

enum ShiftType {
  MORNING        // 06:00 - 14:00 default
  AFTERNOON      // 14:00 - 22:00 default
  NIGHT          // 22:00 - 06:00 default
  CUSTOM         // Template tanımlı
  ON_CALL        // Çağrı üzerine (denizcilik watch)
}

enum HandoverStatus {
  PENDING        // Yazılmadı (vardiya kapanışı zorunlu)
  SUBMITTED      // Yazıldı
  ACKNOWLEDGED   // Sonraki vardiya teknisyeni okudu/onayladı
}

enum OvertimeReason {
  EMERGENCY_WO       // Acil iş emri devam ediyor
  HANDOVER_DELAY     // Sonraki vardiya gelmedi
  PLANNED_EXTENSION  // Manager planlı uzatma
  UNCLOCKED          // Clock-out unutuldu (manager düzeltmesi gerek)
  OTHER
}

// ----- ShiftTemplate: tekrar eden vardiya kalıbı tanımı -----
model ShiftTemplate {
  id          String     @id @default(uuid())
  name        String     // "Sabah Vardiyası", "Gece Watch", "Hafta Sonu Nöbet"
  type        ShiftType  @default(CUSTOM)

  startTime   String     // "06:00" - facility timezone'a göre
  endTime     String     // "14:00"
  durationMin Int        // 480 (hesaplanmış, validation için)

  // Rotasyon
  daysOfWeek  Int[]      // [1,2,3,4,5] - 0=Pazar
  rotationDays Int?      // null=sabit; 14=14 gün dönüşümlü pattern

  // Yasal & sektör
  minRestHours      Int  @default(11)  // TR İK 11 saat günlük dinlenme
  requiresHandover  Boolean @default(true)
  countsTowardWeekly Boolean @default(true)  // false = bayram/raporlu sayılmaz

  // Kapsam
  companyId  String
  company    Company   @relation(fields: [companyId], references: [id])
  facilityId String?
  facility   Facility? @relation(fields: [facilityId], references: [id])
  sector     Sector?   // null = tüm sektörler, dolu = sektör preset'i

  isActive   Boolean   @default(true)
  createdById String
  createdBy   User     @relation("ShiftTemplateCreator", fields: [createdById], references: [id])
  createdAt  DateTime  @default(now())
  updatedAt  DateTime  @updatedAt

  shifts     Shift[]

  @@index([companyId, facilityId])
  @@index([sector])
}

// ----- Shift: belirli bir tarih+template kombinasyonu -----
model Shift {
  id          String       @id @default(uuid())
  templateId  String?
  template    ShiftTemplate? @relation(fields: [templateId], references: [id])

  // Zaman penceresi
  scheduledStart DateTime
  scheduledEnd   DateTime
  actualStart    DateTime?   // clock-in zamanı
  actualEnd      DateTime?   // clock-out zamanı

  status      ShiftStatus  @default(SCHEDULED)
  type        ShiftType

  // Kapsam
  companyId   String
  company     Company      @relation(fields: [companyId], references: [id])
  facilityId  String
  facility    Facility     @relation(fields: [facilityId], references: [id])

  assignments    ShiftAssignment[]
  handover       ShiftHandover?
  overtimeLogs   OvertimeLog[]
  breaks         ShiftBreak[]

  notes       String?

  createdAt   DateTime     @default(now())
  updatedAt   DateTime     @updatedAt

  @@index([companyId, facilityId, scheduledStart])
  @@index([status, scheduledStart])
}

// ----- ShiftAssignment: bir vardiyaya bir veya daha fazla kullanıcı atama -----
model ShiftAssignment {
  id          String   @id @default(uuid())
  shiftId     String
  shift       Shift    @relation(fields: [shiftId], references: [id], onDelete: Cascade)

  userId      String
  user        User     @relation("ShiftAssignmentUser", fields: [userId], references: [id])

  // Geofence + GPS (KVKK rıza ile)
  clockInLat  Float?
  clockInLng  Float?
  clockOutLat Float?
  clockOutLng Float?
  consentToGps Boolean @default(false)

  // Devam durumu
  clockedInAt   DateTime?
  clockedOutAt  DateTime?
  clockedInBy   String?   // userId — manager düzeltmesi varsa
  clockedOutBy  String?

  notes       String?

  createdAt   DateTime @default(now())
  updatedAt   DateTime @updatedAt

  @@unique([shiftId, userId])
  @@index([userId, clockedInAt])
}

// ----- ShiftHandover: vardiya kapanışı zorunlu not -----
model ShiftHandover {
  id          String         @id @default(uuid())
  shiftId     String         @unique
  shift       Shift          @relation(fields: [shiftId], references: [id], onDelete: Cascade)

  fromUserId  String
  fromUser    User           @relation("HandoverFrom", fields: [fromUserId], references: [id])
  toUserId    String?        // Otomatik = sonraki vardiya teknisyeni
  toUser      User?          @relation("HandoverTo", fields: [toUserId], references: [id])

  notes       String         // Zorunlu metin
  relatedWorkOrders String[] // WO ID listesi (yarım kalan, devam eden)

  status      HandoverStatus @default(PENDING)
  acknowledgedAt DateTime?

  // Opsiyonel: ses kayıt (V3, Whisper transkripsiyon)
  voiceTranscript String?
  voiceUrl        String?    // S3 / Box

  companyId   String
  company     Company        @relation(fields: [companyId], references: [id])

  createdAt   DateTime       @default(now())
  updatedAt   DateTime       @updatedAt

  @@index([toUserId, status])
}

// ----- OvertimeLog: fazla mesai kayıt + manager onay -----
model OvertimeLog {
  id          String         @id @default(uuid())
  shiftId     String
  shift       Shift          @relation(fields: [shiftId], references: [id])

  userId      String
  user        User           @relation("OvertimeUser", fields: [userId], references: [id])

  startedAt   DateTime
  endedAt     DateTime?
  durationMin Int            // ölçülen fazla mesai
  reason      OvertimeReason

  approvedBy  String?        // manager userId
  approvedAt  DateTime?
  rejectedAt  DateTime?
  rejectionReason String?

  // SGK e-Bordro export field'ı (V3)
  payrollExported Boolean @default(false)

  companyId   String
  company     Company        @relation(fields: [companyId], references: [id])

  createdAt   DateTime       @default(now())

  @@index([userId, startedAt])
  @@index([approvedBy, approvedAt])
}

// ----- ShiftBreak: yasal mola kayıt -----
model ShiftBreak {
  id          String   @id @default(uuid())
  shiftId     String
  shift       Shift    @relation(fields: [shiftId], references: [id], onDelete: Cascade)

  userId      String
  user        User     @relation("BreakUser", fields: [userId], references: [id])

  startedAt   DateTime
  endedAt     DateTime?
  durationMin Int?

  isLegalRequired Boolean @default(false)  // 7.5sa altında 30dk gerek

  createdAt   DateTime @default(now())

  @@index([shiftId])
}

// ----- ShiftConsent: KVKK rıza takibi -----
model ShiftConsent {
  id          String   @id @default(uuid())
  userId      String   @unique
  user        User     @relation("ShiftConsentUser", fields: [userId], references: [id])

  gpsTrackingConsent Boolean @default(false)
  gpsConsentGivenAt  DateTime?
  gpsConsentRevokedAt DateTime?

  voiceRecordingConsent Boolean @default(false)  // V3
  voiceConsentGivenAt   DateTime?

  // VERBIS uyumu
  consentVersion String  // "v1.0", "v2.0" — değişen rıza metni
  consentText    String  // Tam rıza metni snapshot

  companyId   String
  company     Company  @relation(fields: [companyId], references: [id])

  createdAt   DateTime @default(now())
  updatedAt   DateTime @updatedAt
}
```

---

## Personnel Tablosu Bağlantı Noktaları

`User` modeline 8 yeni relation eklenir:
- `shiftAssignments` (ShiftAssignment[])
- `shiftTemplatesCreated` (ShiftTemplate[])
- `handoversFrom` (ShiftHandover[])
- `handoversTo` (ShiftHandover[])
- `overtimeLogs` (OvertimeLog[])
- `shiftBreaks` (ShiftBreak[])
- `shiftConsent` (ShiftConsent?)
- (audit log relations zaten var)

**Yeni Personnel tablosu YOK** — Neryth zaten User'ı Personnel olarak kullanıyor. RBAC zaten var.

---

## RBAC Matrisi

| Aksiyon | SUPER_ADMIN | ADMIN | MANAGER | TECHNICIAN | VIEWER | REQUESTER |
|---------|-------------|-------|---------|------------|--------|-----------|
| ShiftTemplate oluştur/düzenle | ✓ | ✓ | ✓ (kendi facility) | ✗ | ✗ | ✗ |
| Shift oluştur | ✓ | ✓ | ✓ (kendi facility) | ✗ | ✗ | ✗ |
| ShiftAssignment | ✓ | ✓ | ✓ | ✗ | ✗ | ✗ |
| Clock-in/out (kendi shift'i) | ✓ | ✓ | ✓ | ✓ | ✗ | ✗ |
| Clock-in/out (başkasının) | ✓ | ✓ | ✓ (düzeltme) | ✗ | ✗ | ✗ |
| Handover yaz (kendi shift'i) | ✓ | ✓ | ✓ | ✓ | ✗ | ✗ |
| Handover acknowledge | ✓ | ✓ | ✓ | ✓ (sonraki) | ✗ | ✗ |
| Overtime onay | ✓ | ✓ | ✓ | ✗ | ✗ | ✗ |
| Tüm shift'leri görüntüle | ✓ | ✓ (facility) | ✓ (facility) | ✗ (sadece kendi) | ✓ (read-only facility) | ✗ |
| KVKK rıza yönet (kendi) | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| Payroll export | ✓ | ✓ | ✗ | ✗ | ✗ | ✗ |

---

## Mobile UI Flow

### Saha Teknisyeni Flow

```
1. Login → /dashboard/technician (route split — UX Council kararı)
2. Dashboard üst kart: "Vardiya 08:00-16:00 · Clock-in beklenir"
3. Clock-in butonu (BİG):
   ┌──────────────────────────────────┐
   │ 🔘 CLOCK-IN — Sabah Vardiyası    │
   │     08:00 başlangıç              │
   │     Konum: Tesis A (GPS rıza?)   │
   └──────────────────────────────────┘
4. Tap → POST /api/shifts/clock-in
   - Rıza varsa GPS yakala
   - Geofence kontrolü (V2)
   - Shift.status = ACTIVE
5. Aktif vardiya boyunca üst kart "Vardiya devam ediyor · 3sa 12dk kaldı"
6. Vardiya sonu yaklaşırken (15 dk önce) push: "Vardiyan bitmek üzere, handover hazırla"
7. Clock-out butonu (BİG):
   ┌──────────────────────────────────┐
   │ 🔴 CLOCK-OUT — 16:00 hedef       │
   │ Handover notu (zorunlu)          │
   │ [Metin alanı]                    │
   │ Yarım kalan WO seç (opsiyonel)   │
   └──────────────────────────────────┘
8. POST /api/shifts/clock-out
   - Handover zorunlu kayıt
   - Overtime detect: actualEnd > scheduledEnd → OvertimeLog oluştur
   - Push: Sonraki vardiya teknisyenine "Handover bekliyor"
```

### Manager Flow (desktop)

```
1. Login → /dashboard/manager
2. Sidebar → "Vardiya Yönetimi"
3. Şu page'ler:
   - /shifts/calendar — Haftalık takvim, drag-drop atama
   - /shifts/templates — Template CRUD
   - /shifts/handovers — Inbox: PENDING handover'lar
   - /shifts/overtime — Inbox: onay bekleyen OvertimeLog
   - /shifts/alarms — TR yasal alarm (V2: 45h aşımı, 11h dinlenme yok)
4. Haftalık takvim:
   ┌────┬────┬────┬────┬────┬────┬────┐
   │Pzt │Sal │Çar │Per │Cum │Cmt │Paz │
   ├────┼────┼────┼────┼────┼────┼────┤
   │S A │S A │S A │S B │S B │OFF │OFF │ ← Ahmet (sabah)
   │A B │A B │A C │A C │A C │A D │OFF │ ← Mehmet (sıralı)
   │N D │N D │N E │OFF │N E │N E │N F │ ← Ali (gece)
   └────┴────┴────┴────┴────┴────┴────┘
   Drag-drop ile atama; çakışma uyarısı (kullanıcı 2 vardiyaya aynı gün atanamaz).
```

---

## KVKK + SGK + STCW Uyumu (Somut Maddeler)

### KVKK
1. **Açık rıza** — `ShiftConsent.gpsTrackingConsent = true` olmadan GPS yakalanmaz.
2. **Veri minimizasyonu** — GPS sadece clock-in/out anında, sürekli tracking yok.
3. **Rıza geri çekme** — Kullanıcı her zaman `/settings/privacy` üzerinden geri alabilir.
4. **5-yıl retention** — ShiftAssignment ve OvertimeLog 5 yıl saklanır (SGK denetim).
5. **VERBIS envanter** — "Çalışan vardiya bilgisi" kişisel veri envanterine eklenir.
6. **Anonim metrik** — Dashboard metric'lerde isim gizlenir (sadece manager yetkili).

### SGK + İş Kanunu 4857
1. **Haftalık 45 saat** — Pazartesi-Pazar arası toplam çalışma 45h'ı aşarsa manager alarmı.
2. **11 saat dinlenme** — Ardışık 2 vardiya arası min 11 saat.
3. **Hafta tatili** — 6 gün üst üste çalışma sonra 1 gün dinlenme zorunlu.
4. **Yasal mola** — 4-7.5sa = 30dk, 7.5sa+ = 1h (otomatik ShiftBreak suggested).
5. **Gece çalışması** — 20:00-06:00 arası max 7.5sa, 18 yaş altı yasak (User.dateOfBirth check).
6. **Fazla mesai limit** — Yıllık 270 saat (kullanıcı bazında counter).
7. **Hamile/yeni anne koruma** — User.hasPregnancyProtection true ise gece vardiyası reddetme hakkı.
8. **Çocuklu işçi** — User.hasChildUnder3 true ise gece vardiyası sınırlı.
9. **e-Bordro export** (V3) — SGK uyumlu CSV/PDF format.
10. **İş kazası raporu** — Vardiya sırasında WO kazası kaydı (Incident model, V3+ entegrasyon).

### STCW (Maritime)
11. **24 saatte min 10h dinlenme** — STCW Manila Amendments.
12. **7 günde min 77h dinlenme** — STCW.
13. **2 segmenti aşmayan parça** — Dinlenme bölünebilir, biri min 6h.
14. **Watch handover** — Köprü/makine dairesi vardiya değişimi formal log (Maritime preset).

---

## V1 MVP — Detaylı Plan (2-3 hafta, 80-100 saat)

### Backend (~50 saat)
- **Prisma migration** — 6 model + User relations (4 saat)
- **ShiftTemplate CRUD** — Routes + service + validation (8 saat)
- **Shift CRUD + scheduling** — Cron job: günlük 00:00 sonraki gün Shift'leri ShiftTemplate'lerden üret (12 saat)
- **ShiftAssignment** — Atama + çakışma kontrol (6 saat)
- **Clock-in/out endpoint** — POST `/api/shifts/clock-in`, `/api/shifts/clock-out` (8 saat)
- **Handover service** — Submit + acknowledge + notification (6 saat)
- **OvertimeDetection service** — Cron + manager inbox + email (6 saat)

### Frontend Mobile (~20 saat)
- **TechnicianDashboard vardiya kartı** — Clock-in/out big button (4 saat)
- **Handover dialog** — Zorunlu textarea + WO seçim (4 saat)
- **/shifts/my page** — Geçmiş vardiyalarım listesi (3 saat)
- **Push notification setup** — Vardiya başlangıç + bitiş (3 saat)
- **i18n 11 dil** — Türkçe primary, EN/ES/ZH/DE/RU full, AR/FR/JA/KO/PT bundles (6 saat)

### Frontend Desktop (~15 saat)
- **Manager /shifts/calendar** — Haftalık drag-drop (8 saat)
- **/shifts/templates** — CRUD (3 saat)
- **/shifts/handovers** — Inbox (2 saat)
- **/shifts/overtime** — Onay inbox (2 saat)

### QA + Documentation (~10 saat)
- **Unit tests** — Schedule logic, overtime detection, RBAC (4 saat)
- **Integration tests** — Clock-in/out flow, handover acknowledge (3 saat)
- **Documentation** — Admin guide, technician guide (3 saat)

**Toplam V1**: ~95 saat = 2-3 hafta (1 full-time dev) veya 1.5 hafta (2 dev paralel).

---

## V2 — 1-2 ay (160-200 saat)

- Auto-rotation rules engine (40 saat)
- Geofence + KVKK rıza akışı (30 saat)
- Swap requests + manager onay (20 saat)
- WO → Shift binding (auto-assignment) (25 saat)
- TR yasal alarm panosu (45h/11h/6gün) (25 saat)
- STCW Maritime preset (20 saat)
- QA + i18n (20 saat)

---

## V3 — 3-6 ay (300-400 saat)

- Forecast & coverage (80 saat)
- Predictive overtime risk (60 saat)
- Payroll export SGK uyumlu (80 saat)
- Sector packs (STCW + FTL + LOTO) (60 saat)
- Mola yönetimi + push (40 saat)
- Multi-facility coverage map (40 saat)
- Voice handover Whisper (40 saat)
- QA + i18n + KVKK audit (60 saat)

---

## İterasyon Notları

### Run #1 — 2026-05-13T02:30 — V0 → V1 (initial spec)
- 6 Prisma model tanımlandı
- RBAC matrisi 6 rol × 11 aksiyon çıkarıldı
- Mobile + Desktop UI flow textual mockup
- KVKK + SGK + STCW 14 madde somut compliance
- 3-faz roadmap saat-budget'lı
- Personal Inbox (FC-05) ile sinerji tespit edildi

### Run #2 (gelecek, 2026-05-13T14:30+) — V1 → V1.1 planı
- Manager flow drag-drop detayı
- Schema review (`neryth_analyst` delege)
- Türkiye iş hukuku avukat görüşü gerekirse (V2 öncesi blok)
- Personnel Inbox FC-05 entegrasyon noktaları detaylanır

---

## Açık Kararlar (decisions_pending'e)

### D-FS-01 — V1 timing
**Soru**: V1 MVP'yi şimdi mi başlatalım, yoksa FC-05 (Personal Inbox) önce ship edip Vardiya V1 ona bağlanır mı?

**Conductor tavsiyesi**: FC-05 önce (1-3 gün), sonra Vardiya V1 (2-3 hafta). Toplam 4 hafta, mimari doğru.

**Kaan kararı**: bekliyor.
