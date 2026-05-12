# Feature Scout — General SaaS + Shift Tracking

**Tarih:** 2026-05-13 02:30 (Conductor Feature Scout track)
**Scout kapsamı:** GENERAL_SAAS (Notion automations, Linear cycles, Asana goals, Slack workflow) + SHIFT_TRACKING (When I Work, Deputy, Connecteam, Microsoft Teams Shifts, Workyard)
**Bağlam:** Neryth V6 multi-tenant multi-sector CMMS (11 sektör, mobile-first, %60 saha teknisyeni)
**Schema referansı:** `backend/prisma/schema.prisma` — Personnel = `User` (rank'lı), `Facility.sector` enum, RBAC 6 katman
**Web fetch:** Atlandı (sandbox ısınma maliyeti); training knowledge + iç schema okuması ile ilerlendi. Pre-V1 prototip öncesi spot-check önerilir.

---

## GENERAL_SAAS (Notion, Linear, Asana, Slack)

### TL;DR

Dört üründen çıkarılan ortak desen: **(1) tekrarlayan iş yükünü "cycle/sprint/iteration" objesine bağla**, **(2) hedef ve KPI'ları işin kendisine grafik olarak iliştir**, **(3) konuşmayı ürünün içinden çıkarma**, **(4) basit otomasyon kuralları (if-this-then-that) ile manuel takibi öldür**. Neryth zaten WO/PM/SLA/Checklist/Compliance gibi "iş objeleri" sahibidir; eksiklik = bunların üstüne **cadence + hedef + otomasyon + bağlamsal sohbet** katmanı.

8 kandidattan 3 tanesi (FC-01, FC-03, FC-08) shift tracking ile direkt bitişik veya onun altyapısını besler. Diğer 5 tanesi orta vadeli (V2–V3) "iş yönetimi" katmanı için adaydır.

### Kandidatlar

#### FC-01 — Maintenance Cycle (Linear cycles paterni)
- **Kaynak:** Linear cycles, Asana sprint, GitHub Projects iterations
- **Fayda:** Bakım haftası/ayı/3-ay penceresi üst-objesi. Açılan tüm PM/WO/Checklist otomatik aktif cycle'a bağlanır. Cycle kapanışında "tamamlanma %, kayan WO, plan-fiili sapma" otomatik raporu üretilir. SLA gecikme nedeni bu metrikten ölçülür.
- **Effort:** M (5–7 gün) — yeni `MaintenanceCycle` modeli, WO/PM'e `cycleId` foreign key, cycle kapanış cron + frontend "Cycle View" sayfası.
- **Risk:** Düşük. Mevcut Reporting modülü ile çakışmaz; reporting'i besler.
- **Neryth context:** Denizcilikte "sefer dönemi", imalatta "üretim haftası", enerji'de "shutdown window" karşılığı. Sektör-agnostik label (i18n) ile aynı model, farklı isim.

#### FC-02 — Facility OKRs / Goal Tracking (Asana Goals paterni)
- **Kaynak:** Asana Goals, Notion Goals database, Lattice OKR
- **Fayda:** Facility seviyesinde ölçülebilir hedef (örn. "MTTR < 4 saat", "PM uyum %95", "downtime <30sa/ay"). Hedef her gece otomatik beslenir (mevcut metric ihalesi mevcut: WO duration, PM compliance). Manager dashboard'da progress ring.
- **Effort:** M (4–6 gün) — `FacilityGoal` modeli + 6 hazır metric formula + cron + UI ring.
- **Risk:** Düşük. Reporting altında, salt-okuma kullanıcı için VIEWER yeterli.
- **Neryth context:** Plan-A müşterileri için satış argümanı (rakip CMMS'lerde nadir). Sektör presetlerinde default hedefler önerilebilir (denizcilikte certificate expiry uyumu, imalat'ta OEE).

#### FC-03 — Inline Notion-style Comments + @Mentions (Notion comment thread paterni)
- **Kaynak:** Notion inline comments, Linear comments, Jira mentions
- **Fayda:** WO / Asset / Checklist / Shift handover satırına direkt yorum + @kullanıcı bildirimi. Konuşma maile/whatsapp'a kaçmaz, audit'te kalır, RAG'a bağlanır. KVKK için "konuşma silindi" işaretlenmiş olur (hard delete yok, soft-mask).
- **Effort:** M (5–7 gün) — `Comment` polymorphic tablo (entityType+entityId), websocket push, frontend yorum drawer.
- **Risk:** Orta. Bildirim spamı kontrolü gerek (V2 mute/digest), RAG'a girerse PII filtresi şart.
- **Neryth context:** Shift handover scenario ile birebir uyumlu — vardiya teslim notu = handover entity'ye comment thread. Bir taşla iki kuş.

#### FC-04 — Slack-style Workflow Builder (basit otomasyon)
- **Kaynak:** Slack Workflow Builder, Zapier, Notion Automations
- **Fayda:** No-code kural: "WO 24 saatte kapanmazsa MANAGER'a Telegram bildirimi gönder ve SLA breach=true işaretle." Müşteri kendi süreçlerini kodsuz kuruyor. Mevcut Communication & Notification System (Phase 5) altyapısının üstüne oturuyor.
- **Effort:** L (10–14 gün) — trigger/condition/action DAG editor + sandboxed action runtime + BullMQ scheduler.
- **Risk:** Yüksek. Tenant infinite-loop, action quota, error retry karmaşası. V3 öncesi açılmamalı.
- **Neryth context:** Enterprise plan up-sell vehicle. Ship'ten önce yapmaya gerek yok.

#### FC-05 — Asana-style Personal Inbox (My Tasks zero state)
- **Kaynak:** Asana My Tasks, Linear My Issues, Notion My Page
- **Fayda:** Her kullanıcı login sonrası "Bana atanan + Bana mention + Bugün vadeli + Aktif vardiya" tek liste görür. Şu an Neryth'te kullanıcı dashboard'a düşüyor ama "kendi işi"ne ulaşmak için 3 menü atlıyor.
- **Effort:** S (2–3 gün) — yeni `/inbox` route, mevcut endpoint'leri agreg.
- **Risk:** Sıfır.
- **Neryth context:** Saha teknisyeni mobile'da çok kazanır. SHIFT_TRACKING V1'de "Bugün vardiyam" widget'ı buraya gider.

#### FC-06 — Linear-style Triage Queue
- **Kaynak:** Linear triage, Intercom inbox triage
- **Fayda:** REQUESTER tarafından açılan WO request'leri MANAGER için tek bir triage kuyruğunda. Triage'da: kabul / reddet / öncelik ata / facility ata. SLA timer kabulden başlar.
- **Effort:** S (2–4 gün) — yeni `wo_status=TRIAGE` + Manager UI tab.
- **Risk:** Düşük. Mevcut WO state machine'e bir state ekler.
- **Neryth context:** REQUESTER rolünün "boşa istek açma" problemine cevap. Mevcut RBAC matrix ile uyumlu.

#### FC-07 — Notion Database Views (kanban/calendar/timeline switcher)
- **Kaynak:** Notion database views, Airtable views, Linear views
- **Fayda:** WorkOrders listesi → tab ile Kanban / Calendar / Timeline / Map (facility lat-lng). Kullanıcı tercihi `View` modelinde persist.
- **Effort:** M (5–8 gün) — paylaşılan KanbanBoard zaten var (audit raporundan), eklenecek: Calendar view + Timeline (gantt-lite) + saved view persist.
- **Risk:** Düşük. Mevcut shared component portföyü (`KanbanBoard`, `BulkActionBar`) baz hazır.
- **Neryth context:** Maintenance planner persona (Manager) için zaman kazandırır. Vardiya planlama UI'ı da bunu reuse eder (Calendar view = shift calendar).

#### FC-08 — Slack-style Status Update Cron (digest)
- **Kaynak:** Geekbot, Slack standup, Linear weekly update
- **Fayda:** Manager'a haftada bir "Bu hafta açılan WO, kapanan WO, kayan PM, SLA breach, aktif personel" digest e-posta + in-app notification. Müşteri "aktif kullanım" hissini kaybetmiyor.
- **Effort:** S (2–3 gün) — BullMQ haftalık cron + email template + 6-7 metric.
- **Risk:** Sıfır.
- **Neryth context:** Beta sonrası retention silahı. Yöneticiyi haftada bir geri çekmek = churn'ü düşürür.

#### Önceliklendirme matrisi

| Kandidat | Effort | Fayda | Risk | V-faz öneri |
|---|---|---|---|---|
| FC-05 Personal Inbox | S | Yüksek | 0 | V1 (post-shift V1) |
| FC-08 Weekly Digest | S | Orta | 0 | V1 |
| FC-06 Triage Queue | S | Orta | Düşük | V1–V2 |
| FC-01 Maintenance Cycle | M | Yüksek | Düşük | V2 |
| FC-03 Inline Comments | M | Yüksek | Orta | V2 (shift handover ile birlikte) |
| FC-02 Facility OKRs | M | Orta-Yüksek | Düşük | V2 |
| FC-07 Multi-view Lists | M | Orta | Düşük | V2 |
| FC-04 Workflow Builder | L | Yüksek | Yüksek | V3+ |

---

## SHIFT_TRACKING — VARDİYA TAKİBİ DERİN ANALİZ

### TL;DR

Vardiya = Neryth'in eksik kalan **"insan zamanı"** modülü. Şu an WO/PM "iş zamanı" tarafını çözüyor, ama hangi teknisyen ne zaman aktif görevde belli değil → planlama körlüğü, fazla mesai sızıntısı, denizcilikte el-değiştirme bilgi kaybı. **Seed feature**: Shift + ShiftAssignment + ShiftHandover + OvertimeLog dört tablosu V1 MVP'de yeterli. V2'de geofence/clock-in, V3'te ML tahmini ve sektör-spesifik kalıplar (deniz 4-saat vardiya, imalat 8/12-saat üçlü) eklenir. **Kritik kısıt:** Türkiye için SGK haftalık 45 saat limiti, 11 saat günlük dinlenme, KVKK'ya göre konum verisinin "açık rıza + amaçla sınırlı" tutulması; **bu üçü tasarımın merkezinde olmalı, sonradan eklenmemeli**.

### 1. Vardiya feature modeli (MVP → V3)

#### V1 MVP (zorunlu, kalansız)
1. **Shift Template** — Tesis yöneticisi haftalık rotasyon kalıbı tanımlar (ör. "Sabah 06:00–14:00", "Akşam 14:00–22:00", "Gece 22:00–06:00"). Kalıp tesis bazlı + sektör default önerisi.
2. **Shift Assignment** — Hangi kullanıcı, hangi gün, hangi vardiyada. Toplu atama (haftalık takvim drag-drop) ve tek atama.
3. **Mobile Clock-in/Clock-out** — Atanan teknisyen vardiyaya geldiğinde tek butonla başlat/bitir. GPS opsiyonel (KVKK rıza akışına bağlı, V1'de devre dışı default).
4. **Handover Notu** — Vardiya kapanışında zorunlu metin alan + opsiyonel WO referansı ("WO-204 yarım kaldı, kompresör basıncı dengelenmedi, Ahmet'e devrettim").
5. **Overtime Detection** — Clock-out - clock-in > planlanan vardiya süresi ise otomatik `OvertimeLog` kaydı + manager onayı için inbox.
6. **Personnel Inbox (FC-05) entegrasyonu** — Teknisyen mobile login → "Bugünkü vardiyam, başlama saatim, devraldığım notlar" widget'ı.

#### V2 (1–2 ay)
7. **Auto-rotation rules** — "Bu kullanıcı 2 hafta gece, 2 hafta gündüz" pattern auto-generator.
8. **Geofence clock-in** — Tesis koordinatına 200m yarıçap. KVKK için açık rıza onay ekranı zorunlu.
9. **Swap requests** — Teknisyen başka biriyle vardiya takası önerir, manager onaylar. Audit log.
10. **WO → Shift binding** — WO açıldığında "şu anki aktif vardiya kim?" otomatik atama önerisi (Manager final onay).
11. **Türkiye yasal alarm panosu** — Hafta 45 saati aşan, 11 saat dinlenmeden çalışan, 6. günde dinlenmesiz çalışan kullanıcılar için manager dashboard'da kırmızı badge.
12. **Maritime preset** — STCW dinlenme saatleri kalıbı (24 saatte minimum 10 saat dinlenme, 7 günde minimum 77 saat).

#### V3 (3–6 ay)
13. **Forecast & coverage** — Önümüzdeki 4 hafta vardiya boşluk tahmini (izinli, raporlu, atanmamış) — ML değil, basit kapasiteyi sayan rule engine.
14. **Predictive overtime risk** — "Bu kullanıcı bu hafta 41 saatte, bir vardiya daha verirsen 45 limitini aşar" uyarısı.
15. **Payroll export** — SGK uyumlu CSV/PDF export (e-Bordro entegrasyon yerine önce export).
16. **Sector packs** — Deniz STCW + havacılık FTL (Flight Time Limitations) + enerji shutdown lockout/tagout vardiya kalıpları.
17. **Mola yönetimi** — Yasal mola hatırlatıcı (push notification), molanın alındığı kayıt.
18. **Multi-facility coverage map** — Kullanıcı birden fazla tesise atanmışsa çakışma kontrolü.
19. **Voice handover** — Sahada elleri dolu teknisyen için sesli not → Whisper transkripsiyon → handover (AI/RAG track ile sinerji).

### 2. Prisma schema önerisi

Aşağıdaki şema mevcut V6 multi-tenant + facility-level mimariye uygun. Tüm tablolar `companyId` ve uygunsa `facilityId` taşır (tenantPrisma extension otomatik filtreler).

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

// ----- Shift: somut planlanmış vardiya instance'ı -----
model Shift {
  id          String       @id @default(uuid())

  // Multi-tenant + facility scope (V6)
  companyId   String
  company     Company      @relation(fields: [companyId], references: [id])
  facilityId  String
  facility    Facility     @relation(fields: [facilityId], references: [id])

  // Kaynak template (opsiyonel — manuel oluşturulmuş olabilir)
  templateId  String?
  template    ShiftTemplate? @relation(fields: [templateId], references: [id])

  type        ShiftType    @default(CUSTOM)
  status      ShiftStatus  @default(SCHEDULED)

  // Planlanan
  scheduledStart DateTime
  scheduledEnd   DateTime
  scheduledDurationMin Int

  // Gerçek (clock-in / clock-out)
  actualStart    DateTime?
  actualEnd      DateTime?
  actualDurationMin Int?

  // Konum (opsiyonel, KVKK rıza şart)
  clockInLat       Float?
  clockInLng       Float?
  clockInAccuracy  Float?    // GPS doğruluk metresi
  clockOutLat      Float?
  clockOutLng      Float?
  geofenceMatched  Boolean?  // V2

  // Notlar
  notes       String?       // Manager not — neden plan değişti vs.

  assignments      ShiftAssignment[]
  handovers        ShiftHandover[]
  overtimeLogs     OvertimeLog[]
  breaks           ShiftBreak[]
  linkedWorkOrders WorkOrder[] @relation("ShiftWorkOrders")  // V2 binding

  createdAt   DateTime     @default(now())
  updatedAt   DateTime     @updatedAt
  deletedAt   DateTime?    // soft delete - KVKK ihtilaf retention için

  @@index([companyId, facilityId, scheduledStart])
  @@index([status])
  @@index([facilityId, scheduledStart])
}

// ----- ShiftAssignment: kullanıcı ↔ vardiya bağı (n-n, primary + backup) -----
model ShiftAssignment {
  id        String   @id @default(uuid())
  shiftId   String
  shift     Shift    @relation(fields: [shiftId], references: [id], onDelete: Cascade)

  userId    String
  user      User     @relation("ShiftAssignmentUser", fields: [userId], references: [id])

  role      String   @default("primary")  // primary, backup, observer, trainee
  isLead    Boolean  @default(false)      // Bu vardiyanın lideri (handover sorumlusu)

  // Swap request (V2)
  swapRequestedWith String?    // başka userId
  swapStatus        String?    // PENDING, APPROVED, REJECTED
  swapApprovedById  String?
  swapApprovedAt    DateTime?

  // Acknowledgement
  acceptedAt    DateTime?     // Kullanıcı vardiya bildirimini açıkça kabul etti
  declinedAt    DateTime?
  declineReason String?

  companyId String       // Denormalize for tenant filtering
  createdAt DateTime     @default(now())
  updatedAt DateTime     @updatedAt

  @@unique([shiftId, userId])
  @@index([userId, companyId])
  @@index([companyId, shiftId])
}

// ----- ShiftHandover: vardiya teslim notu -----
model ShiftHandover {
  id        String         @id @default(uuid())
  shiftId   String
  shift     Shift          @relation(fields: [shiftId], references: [id], onDelete: Cascade)

  // Kim devrediyor → kim devralıyor
  fromUserId String
  fromUser   User          @relation("HandoverFrom", fields: [fromUserId], references: [id])
  toUserId   String?       // null = "vardiya kapandı, bir sonraki vardiya atandığında bağlanır"
  toUser     User?         @relation("HandoverTo", fields: [toUserId], references: [id])

  status    HandoverStatus @default(PENDING)
  summary   String         // Zorunlu metin — ne yapıldı, ne yarım kaldı
  risks     String?        // Riskli durum (basınç anomalisi, ekipman ısınması vb.)

  // İlişkili objeler
  linkedWorkOrderIds String[] @default([])     // WO-id array
  linkedAssetIds     String[] @default([])
  attachmentKeys     String[] @default([])     // S3 obj key — foto/ses kayıt

  // Acknowledgement
  acknowledgedAt   DateTime?
  acknowledgedNote String?      // Devralan kişinin "okudum, anladım, şu noktayı sordum" notu

  // Audit
  companyId  String
  facilityId String
  createdAt  DateTime       @default(now())
  updatedAt  DateTime       @updatedAt

  @@index([companyId, facilityId])
  @@index([shiftId])
  @@index([status])
}

// ----- OvertimeLog: fazla mesai kaydı + onay akışı -----
model OvertimeLog {
  id        String         @id @default(uuid())
  shiftId   String
  shift     Shift          @relation(fields: [shiftId], references: [id], onDelete: Cascade)

  userId    String
  user      User           @relation("OvertimeUser", fields: [userId], references: [id])

  // Fazla mesai bilgileri
  startTime DateTime       // Planlı bitişten sonraki ilk dakika
  endTime   DateTime?      // null = devam ediyor
  durationMin Int?

  reason    OvertimeReason @default(OTHER)
  reasonNote String?

  // Onay
  status          String   @default("PENDING")  // PENDING, APPROVED, REJECTED, AUTO_APPROVED
  approvedById    String?
  approvedBy      User?    @relation("OvertimeApprover", fields: [approvedById], references: [id])
  approvedAt      DateTime?
  rejectedReason  String?

  // SGK & payroll
  isCompensated   Boolean  @default(false)  // ödendi/serbest izin ile kapatıldı
  compensationType String? // "PAYMENT", "TIME_OFF", "UNPAID"
  payrollExportedAt DateTime?  // null = henüz bordroda yok

  // Yasal flag (TR)
  exceedsWeeklyLimit  Boolean @default(false)  // hafta 45 saati aştı mı
  exceedsDailyLimit   Boolean @default(false)  // 11 saat dinlenmesiz çalıştı mı

  companyId  String
  facilityId String
  createdAt  DateTime      @default(now())
  updatedAt  DateTime      @updatedAt

  @@index([companyId, userId])
  @@index([userId, startTime])
  @@index([status])
  @@index([exceedsWeeklyLimit, exceedsDailyLimit])
}

// ----- ShiftBreak: yasal mola kaydı (V2) -----
model ShiftBreak {
  id        String   @id @default(uuid())
  shiftId   String
  shift     Shift    @relation(fields: [shiftId], references: [id], onDelete: Cascade)

  userId    String
  user      User     @relation("ShiftBreakUser", fields: [userId], references: [id])

  type      String   @default("LEGAL")  // LEGAL (yasal mola), MEAL (yemek), PERSONAL
  startTime DateTime
  endTime   DateTime?
  durationMin Int?

  // TR yasası: 4 saatten az = 15dk, 4-7.5 saat = 30dk, 7.5+ saat = 60dk
  isLegallyRequired Boolean @default(true)
  isCompliant       Boolean? // null=devam, true/false=tamamlandığında hesap

  companyId String
  createdAt DateTime @default(now())

  @@index([companyId, shiftId])
  @@index([userId, startTime])
}

// ----- Kullanıcı KVKK rızası (vardiya bağlamı için) -----
model ShiftConsent {
  id          String   @id @default(uuid())
  userId      String   @unique
  user        User     @relation("ShiftConsent", fields: [userId], references: [id])

  // KVKK 5/2 açık rıza maddeleri
  locationTracking   Boolean   @default(false)
  locationConsentAt  DateTime?
  locationRevokedAt  DateTime?

  biometricClockIn   Boolean   @default(false)  // V3 yüz tanıma vb.
  biometricConsentAt DateTime?

  payrollDataExport  Boolean   @default(true)   // Standart İK gerekliliği
  payrollConsentAt   DateTime?

  // Versiyonlama — sözleşme metni güncellenirse re-consent gerek
  consentVersion     String   @default("1.0")
  consentText        String   // Onaylanan tam metin (audit)

  companyId   String
  createdAt   DateTime @default(now())
  updatedAt   DateTime @updatedAt

  @@index([companyId, userId])
}
```

**Schema notları:**
- Tüm tablolarda `companyId` denormalize → tenantPrisma middleware filtresi kırılmaz.
- `Shift.facilityId` zorunlu → facility-level RBAC ile uyumlu (non-admin kullanıcı sadece atandığı tesisin vardiyalarını görür).
- `deletedAt` soft delete → KVKK ihtilaf veya iş davası 5 yıl retention için ham silme yapılmaz.
- Polymorphic comment (FC-03) Shift ve ShiftHandover'a otomatik bağlanır → ayrı yorum tablosu gerekmez.
- `ShiftAssignment` n-n: bir vardiyaya birden fazla teknisyen (primary + backup) atanabilir; bir teknisyen aynı tarihte birden fazla tesiste çakışırsa V2 validation reddeder.

### 3. Personnel tablosu bağlantı noktaları

Mevcut Neryth'te "Personnel" = `User` modeli (rankId, role, companyId). Vardiya tarafı `User` üzerinden direkt çalışır; ayrı Personnel tablosuna gerek yok. Bağlantılar:

| User alanı | Shift modüldeki kullanımı |
|---|---|
| `User.id` | `ShiftAssignment.userId`, `OvertimeLog.userId`, `ShiftHandover.fromUserId/toUserId` |
| `User.role` | RBAC kontrol — TECHNICIAN = clock-in/out; MANAGER = template+atama+onay; VIEWER = read-only; REQUESTER = vardiya görmez |
| `User.rankId` → `Rank.canApprove` | Fazla mesai onay yetkisi — sadece `canApprove=true` rank'lar `OvertimeLog.approvedById` olabilir |
| `User.companyId` | Tenant izolasyon |
| `FacilityAssignment` (mevcut) | Kullanıcı sadece atandığı tesisin vardiyalarına eklenebilir → çapraz tesis atama validation hatası |

**User modeline eklenmesi gereken ilişkiler:**
```prisma
model User {
  // ... mevcut alanlar
  shiftAssignments   ShiftAssignment[] @relation("ShiftAssignmentUser")
  handoversSent      ShiftHandover[]   @relation("HandoverFrom")
  handoversReceived  ShiftHandover[]   @relation("HandoverTo")
  overtimeLogs       OvertimeLog[]     @relation("OvertimeUser")
  overtimeApprovals  OvertimeLog[]     @relation("OvertimeApprover")
  shiftBreaks        ShiftBreak[]      @relation("ShiftBreakUser")
  shiftConsent       ShiftConsent?     @relation("ShiftConsent")
  templatesCreated   ShiftTemplate[]   @relation("ShiftTemplateCreator")

  // Vardiya konfigürasyonu (default ayarlar)
  defaultShiftPreference String?  // "MORNING" | "NIGHT" | null
  maxHoursPerWeek        Int?     @default(45)   // TR default; kullanıcı bazlı override
  excludedFromAutoRotation Boolean @default(false) // izinli/raporlu/yarı-zamanlı
}
```

**RBAC matrisi (vardiya modülü için):**

| Aksiyon | SUPER_ADMIN | ADMIN | MANAGER | TECHNICIAN | VIEWER | REQUESTER |
|---|---|---|---|---|---|---|
| Template oluştur | ✓ | ✓ | ✓ (kendi tesisinde) | × | × | × |
| Vardiya planla / atama | ✓ | ✓ | ✓ | × | × | × |
| Clock-in / Clock-out | × | × | × (kendi vardiyası) | ✓ (kendi vardiyası) | × | × |
| Handover yaz | × | × | ✓ | ✓ | × | × |
| Handover okuma | ✓ | ✓ | ✓ | ✓ (kendi tesisi) | ✓ (kendi tesisi, read-only) | × |
| Overtime onay | ✓ | ✓ | ✓ (rank.canApprove) | × | × | × |
| KVKK rıza yönetimi | × | × | × | ✓ (kendi) | × | × |
| Payroll export | ✓ | ✓ | × | × | × | × |

### 4. Mobile UI flow

Mobile-first prensibi: %60 kullanıcı saha teknisyeni (TECHNICIAN). 1-thumb erişim, network'süz queue, 44px+ touch target. Manager flow ayrıca masaüstü için optimize.

#### Saha teknisyeni flow (TECHNICIAN, mobil 380px)

**Ekran 1 — Vardiyam (Dashboard widget, FC-05 Personal Inbox içinde)**
- Üstte büyük zaman: "Bugün 14:00 — Akşam Vardiyası"
- Durum chip: `SCHEDULED` | `ACTIVE (3sa 15dk)` | `COMPLETED`
- Devraldığım handover (varsa) → "Önceki vardiyadan 2 not — Görüntüle" CTA
- Tek büyük buton: **CLOCK-IN** (sticky, primary cyan, 56px height)

**Ekran 2 — Clock-in onay**
- Vardiya bilgisi + tesis adı
- KVKK konum sorusu (eğer rıza varsa): "Konumun kaydedilecek — onaylıyor musun?" toggle
- "Vardiyayı başlat" buton
- Backend: `actualStart = now()`, status=ACTIVE, OvertimeLog reset

**Ekran 3 — Aktif vardiya bar (her ekranın üstünde sticky)**
- "Akşam Vardiyası • 03:15:42 / 08:00" timer + progress bar
- Mola butonu (V2) → ShiftBreak başlatır
- WO listesinde "Bu vardiyada açıldı" filtre rozeti

**Ekran 4 — Vardiya kapanışı (clock-out flow, ZORUNLU akış)**
1. **Adım 1/3 — Bitiş onayı:** Planlı 22:00 geçmişse → "32 dakika fazla mesai görünüyor, sebep?" dropdown (`OvertimeReason`)
2. **Adım 2/3 — Handover notu (atlanılamaz):** Çok satırlı textarea + bağlantılı WO seçici + ses kayıt butonu (V3) + foto ekle
3. **Adım 3/3 — Devralan kişi seç:** Bir sonraki vardiya atanmışsa otomatik dolu, yoksa "Vardiya kapandı, atanmamış" + manager bildirim

**Ekran 5 — Önceki handover'ı oku (gelen vardiya teknisyeni)**
- Push notification: "Mehmet vardiya devretti, oku"
- Tam metin + bağlantılı WO link kartları
- "Okudum / Anladım" buton → `HandoverStatus.ACKNOWLEDGED` + opsiyonel soru notu

**Offline davranışı:** Clock-in/out + handover taslağı IndexedDB'ye queue, online olunca push. Eş-zamanlama çakışmasında server actualStart kazanır, mobile fark uyarısı verir.

#### Manager flow (MANAGER, masaüstü öncelikli ama mobile fonksiyonel)

**Ekran 1 — Vardiya Takvimi (haftalık grid, masaüstü)**
- X ekseni: 7 gün, Y ekseni: vardiya slot'ları (Sabah/Akşam/Gece)
- Her hücre: atanan teknisyenler avatar yığını
- Drag-and-drop: teknisyen avatarını hücreye sürükle → ShiftAssignment create
- Sağ panel: "Açık vardiyalar (atanmamış)" + "Çakışma uyarıları" + "Bu hafta 45sa aşan personel"

**Ekran 2 — Template Editor**
- Mevcut template'ler liste
- Yeni template: ad, start/end time, gün seçim chip'leri, rotation pattern, min rest hours
- Sektör preset butonları: "Denizcilik 4-saat watch", "İmalat 3 vardiya", "Enerji 12-12"

**Ekran 3 — Overtime Onay Inbox**
- Bekleyen overtime kayıtları liste (filtre: tesis, kullanıcı, sebep)
- Her satır: kullanıcı, vardiya, fazla mesai süresi, sebep, hafta toplamı, yasal limit badge
- Bulk approve / reject

**Ekran 4 — Yasal Uyum Panosu (TR)**
- 4 kart: "Bu hafta 45sa aşan: 3 kişi", "11sa dinlenmesi aşan: 1 kişi", "6 günlük çalışan: 2 kişi", "Mola almamış: 5 kişi"
- Her karta tıklayınca detay liste + bireysel çözüm aksiyonu

**Ekran 5 — Payroll Export**
- Tarih aralık + facility filtre
- CSV/PDF buton → SGK uyumlu format (kullanıcı, normal saat, fazla mesai saat, gece zammı saat, hafta tatili çalışma saat)

### 5. KVKK + SGK uyumu

#### KVKK (Kişisel Verileri Koruma Kanunu)
Vardiya modülü çalışan konum + zaman + olası biyometrik veri tutar. KVKK 5. ve 6. madde gereği:

1. **Açık rıza zorunlu (konum & biyometri için):** `ShiftConsent` tablosu, kullanıcı tek-tek toggle ile onaylar. Onay metni versiyonlu — sözleşme değişirse re-consent. Default `false`, opt-in.
2. **Amaçla sınırlılık:** Konum sadece clock-in/out anında snapshot, sürekli takip YOK. Geofence sonuç boolean olarak kaydedilir; ham koordinat hassasiyeti 100m'ye yuvarlanır (KVKK Veri Minimizasyonu).
3. **Saklama süresi:** Vardiya verileri 5 yıl (İş Kanunu kayıt zorunluluğu), sonra otomatik soft-delete + anonimleştirme. `OvertimeLog` payroll export sonrası 10 yıl (SGK).
4. **Veri sahibi hakları:** Kullanıcı kendi vardiya geçmişini export edebilir (JSON/PDF). Silme talebi gelirse aktif iş ilişkisi devam ediyorsa reddedilebilir, sona erince anonimleştirme zorunlu.
5. **Veri ihlali bildirimi:** Konum/biyometri sızıntısı = 72 saat içinde KVKK Kuruluna ihbar zorunlu — audit log + alerting (cybersec track A3 ile koordine).
6. **Aydınlatma metni:** Kullanıcı işe başladığında otomatik gösterim — Settings → KVKK sekmesinde her zaman erişilebilir.
7. **VERBIS kayıt:** Tenant kendi VERBIS'ine vardiya modülünü "çalışan kişisel verisi işleme" kategorisi olarak eklemeli — Neryth tenant onboarding'inde uyarı.

#### SGK + 4857 İş Kanunu (Türkiye)
Yasal kısıtlar tasarımda hard-coded validation olmalı, kullanıcı override edemez (sadece SUPER_ADMIN dispatch ile):

1. **Haftalık 45 saat limiti (md. 63):** Bir kullanıcının 7 günlük toplam vardiya süresi 45 saati geçemez. Geçerse `OvertimeLog.exceedsWeeklyLimit=true` + manager dashboard kırmızı uyarı. Hard block opsiyonel (tenant setting).
2. **Günlük 11 saat çalışma dengesi (md. 63):** Bir günde aktif çalışma 11 saati geçerse otomatik uyarı; geçemez kuralı yok ama loglanır.
3. **11 saat ardışık dinlenme (md. 68):** Önceki vardiya bitişi ile sonraki başlangıç arası < 11 saat ise atama validation reddeder. Manager override → audit log + sebep zorunlu.
4. **Hafta tatili (md. 46):** 7 günde min 24 saat ardışık tatil zorunlu. 6 gün üst üste vardiya atanmaya çalışılırsa block + uyarı.
5. **Yasal mola (md. 68):**
   - 4 saatten kısa çalışmada 15 dakika
   - 4-7.5 saat arasında 30 dakika
   - 7.5 saat üstü 60 dakika
   - `ShiftBreak` modeli bu kuralı uygular, kullanıcı clock-out'tan önce mola almadıysa uyarı.
6. **Gece çalışması (md. 69):** 20:00-06:00 arası "gece" sayılır, 7.5 saati geçemez (özel istisnalar dışında). Maritime/enerji watch için sektör override mümkün — gerekçeli.
7. **Fazla mesai (md. 41):** Yıllık 270 saat üst limit. Saat ücretinin %50 zammı ile ödeme veya serbest zaman (1 saat fazla = 1.5 saat izin). `OvertimeLog.compensationType` bu seçimi taşır.
8. **Bordro (e-Bordro):** Aylık çalışma saati + fazla mesai saati SGK bildirimi için CSV/XML export zorunlu (V3 entegrasyon, V1'de CSV yeterli).
9. **18 yaş altı yasağı:** 18 yaş altı çalışan gece vardiyasına atanamaz. `User.birthDate` (yeni alan) kontrolü.
10. **Hamile/emziren çalışan (md. 74):** Hamilelik 7. ayından sonra gece vardiyası yasak — kullanıcı self-declaration toggle + atama block.

**Maritime özel (denizcilik için STCW):**
- STCW 1978 + 2010 Manila amendments: 24 saatte minimum 10 saat dinlenme (2 bloktan az değil, biri 6 saatten az olmamak şartıyla), 7 günde minimum 77 saat dinlenme.
- Sektör=MARITIME ise validation katmanı bu kuralları SGK 45sa'in üzerine ekler.

### 6. 3 fazlı roadmap

#### V1 MVP (2–3 hafta, ~80–100 mühendis-saati)

**Hedef:** Tek tesisli, manuel atamalı, mobile clock-in + handover + temel overtime tespiti. KVKK rıza akışı default kapalı (GPS off).

| Sprint | İçerik | Effort |
|---|---|---|
| Hafta 1 | Prisma migration (4 tablo: Shift, ShiftAssignment, ShiftHandover, OvertimeLog) + tenantPrisma extension + 6 REST endpoint + RBAC middleware | 30sa |
| Hafta 1 sonu | Backend unit + integration test (vitest) + facility isolation testi | 8sa |
| Hafta 2 | Mobile teknisyen UI: "Vardiyam" widget, clock-in/out, handover yazma + okuma | 25sa |
| Hafta 2 | Manager desktop UI: haftalık takvim (tek tesis), drag-drop atama, overtime inbox | 20sa |
| Hafta 3 | i18n 6 dil + offline queue + manuel test pass + tester gate | 12sa |

**Çıktı:** Bir denizcilik müşterisi tek gemiyle 3 vardiya × 4 watch keeper rotasyonunu yönetebilir; her vardiya kapanışında handover notu zorunlu, fazla mesai loglanıyor. Yasal uyum panosu yok (V2), payroll export yok.

**Test kabul kriterleri:**
- Aynı kullanıcı çakışan vardiyaya atanamaz
- TECHNICIAN sadece kendi vardiyasında clock-in yapabilir
- Handover boş bırakılamaz (validation hata)
- VIEWER vardiya görür ama düzenleyemez
- REQUESTER vardiya modülünü göremez
- Cross-tenant erişim 403 döner

#### V2 (1–2 ay sonra, ~160–200 mühendis-saati)

**Hedef:** Yasal uyum panosu + geofence + swap requests + WO binding + sektör preset'leri.

| Modül | İçerik | Effort |
|---|---|---|
| KVKK rıza UI | ShiftConsent tablosu + Settings KVKK tab + onay versiyonlama | 12sa |
| Geofence | Facility lat/lng + clock-in radius kontrol + GPS doğruluk kaydı | 15sa |
| Yasal pano TR | 45sa/11sa/hafta tatili/mola hesap motor (BullMQ cron) + manager dashboard kartlar | 30sa |
| Swap request | Teknisyen takas önerisi + manager onay flow + audit | 18sa |
| WO ↔ Shift binding | WO açılırken aktif vardiya öner + handover'a auto-link | 12sa |
| Mola sistemi | ShiftBreak + push notification + uyumluluk hesap | 15sa |
| Sektör preset | Maritime STCW + Manufacturing 3-vardiya + Enerji 12-12 template'ler | 20sa |
| Auto-rotation | Pattern engine (2 hafta gece / 2 hafta gündüz vb.) | 25sa |
| Mobile polish | Offline queue robust + foto ekleme + sesli not (transkripsiyon V3) | 12sa |
| Test + güvenlik | A3 cybersec review + A5 tester gate | 10sa |

**Çıktı:** Çoklu tesis müşterisi haftalık planı drag-drop ile kurar, sistem yasal ihlal uyarısı verir, swap talepleri akar, vardiya WO'ya bağlanır.

#### V3 (3–6 ay sonra, ~300–400 mühendis-saati)

**Hedef:** Forecast + payroll export + predictive overtime + AI handover özet + sektör pack'leri + multi-facility coverage.

| Modül | İçerik | Effort |
|---|---|---|
| Forecast & coverage | 4-hafta kapsam tahmini + boşluk uyarısı + auto-suggest atama | 40sa |
| Predictive OT risk | Hafta birikim trendi + "bu vardiyayı verirsen 45sa'i aşar" uyarısı | 25sa |
| Payroll export | SGK uyumlu CSV/PDF + Logo/Mikro/Eta bordro format'ları | 35sa |
| e-Bordro entegrasyon | İlk sürüm: opsiyonel API entegrasyonu (3 sağlayıcı) | 60sa |
| AI handover özet | LLM ile "5 vardiya geriye giderek bu asset için ne tartışıldı" özeti (A7 AI track) | 30sa |
| Voice handover | Whisper transcription + saha mobile sesli not | 35sa |
| Sektör pack'leri | Aviation FTL + Energy lockout/tagout + Maritime STCW v2 | 40sa |
| Multi-facility coverage | Teknisyen 2+ tesise atanmış → çakışma + seyahat süresi hesap | 30sa |
| Biometric clock-in | Yüz tanıma (opsiyonel, KVKK rıza şart) | 35sa |
| 18 yaş + hamile koruma | Validation katman + self-declaration | 12sa |
| BI dashboard | Facility-level KPI: vardiya doluluk %, fazla mesai trend, no-show oran | 25sa |

**Çıktı:** Enterprise plan müşterisi 5+ tesis, çoklu sektör (deniz+imalat+enerji), payroll otomasyonu, AI destekli handover. Türkiye'de "vardiya CMMS" segmentinde kategoriksel rakipsiz.

---

## Özet — PM (A0) için karar maddesi

1. **Shift Tracking V1 MVP = açık ara birinci öncelik**, 2-3 hafta budget; mevcut User+Facility+RBAC mimari %85 destekliyor, sadece 4 yeni tablo + 1 mobile flow + 1 desktop takvim.
2. **GENERAL_SAAS skirtinden ilk dalga (FC-05 Inbox + FC-08 Digest + FC-06 Triage)** Shift V1 ile paralel kurulabilir, hepsi S-effort + sıfır risk; Shift'in mobile dashboard'ı buraya yerleşir.
3. **KVKK + SGK uyumu V1'de "ekleme" değil "iskelet" olmalı** — Tablo şemasındaki `exceedsWeeklyLimit`, `ShiftConsent`, `actualDurationMin` alanları başından doğru durmazsa V2-V3'te toplu schema migration ağrısı yaşanır; ilk migration tam dolu gitsin.
