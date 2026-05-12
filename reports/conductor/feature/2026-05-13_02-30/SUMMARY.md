# Feature Scout Raporu — 2026-05-13_02-30

> **Track**: Feature Scout (Run #1, bootstrap'tan sonra ilk feature scout run'u)
> **Tarih**: 2026-05-13T02:30:00+03:00
> **Kaynaklar**:
> - `reports/conductor/feature/2026-05-13_02-30/scouts-cmms-enterprise-maritime.md`
> - `reports/conductor/feature/2026-05-13_02-30/scouts-saas-shift.md`
> **Authority**: READ-ONLY (kod yazılmıyor, roadmap önerisi üretiliyor)

---

## TL;DR

5 scout (CMMS_CORE, ENTERPRISE_OPS, MARITIME_NICHE, GENERAL_SAAS, SHIFT_TRACKING) toplam **~31 feature kandidatı** taradı. Anti-bloat filtresi (5 kriter × 0-2 puan = max 10, kabul şartı ≥6 puan ve hiçbir kriter 0 değil) sonunda:

- **8 ÖNERİLEN** (≥6 puan, 11 sektörden çoğuna fayda, mevcut primitive'lerle %70+ yapılabilir)
- **5 ŞARTLI** (Kaan kararı gerek — strateji veya niş)
- **18 ICEBOX** (reddedilen — niche, bloat, mevcut feature ile overlap, Neryth DNA dışı)

**Seed feature Vardiya Takibi** ilk iterasyon V0→V1 spec'i tamamlandı: 6 Prisma model + KVKK + SGK uyumu + 3-faz roadmap (V1 80-100sa, V2 160-200sa, V3 300-400sa).

**Top 3 ROI quick win**:
1. **QR-Driven Public Work Request Portal** (CMMS_CORE) — 11 sektör tümü, S effort
2. **Personal Inbox** (GENERAL_SAAS FC-05) — 11 sektör, S effort, mobile-first
3. **Risk-Based PM Prioritization** (ENTERPRISE_OPS) — 11 sektör, M effort, formül-based (AI değil)

---

## Önerilen Feature'lar (≥6 puan)

| # | Feature | Skor | Use case (sektör) | Effort | Kaynak | Quick win? |
|---|---------|------|-------------------|--------|--------|------------|
| 1 | **Sub-Work-Orders (parent+children)** | 8/10 | 11/11 | M (1-2 hf) | MaintainX, Limble | – |
| 2 | **QR-Driven Public WR Portal** | 9/10 | 11/11 | S (1-3 gün) | Fiix, Limble | ⭐ |
| 3 | **Parts Availability at WO Creation** | 8/10 | 11/11 | S | UpKeep | ⭐ |
| 4 | **Risk-Based PM Prioritization** | 7/10 | 11/11 | M | IBM Maximo (formül-based) | – |
| 5 | **Class-Specific PMS Compliance Export** | 7/10 | 1/11 Maritime + Aviation+Energy potansiyel | M | DNV ShipManager, ABS | – |
| 6 | **Personal Inbox (FC-05)** | 9/10 | 11/11 | S | Linear, Notion | ⭐ |
| 7 | **Weekly Digest Email (FC-08)** | 7/10 | 11/11 | S | Linear, Asana | – |
| 8 | **Triage Queue (FC-06)** | 7/10 | 8/11 | S | Asana, Linear | – |

### Detaylar (kısa)

#### 1. Sub-Work-Orders
- Parent WO → birden fazla sub-WO, ortak context. Ağırlıklı progress bar.
- Dry-dock, line shutdown, multi-trade construction için kritik.
- Risk: Sub-WO farklı facility/sector seçilirse tenant isolation kırılır. Constraint: parent ile aynı facility.
- SLA breach kuralı: parent vs child? **Karar gerek.**

#### 2. QR-Driven Public WR Portal
- Dış kullanıcı (kiracı, müşteri, ziyaretçi) QR tarar → mobile WR formu açar → fotoğraf + lokasyon + açıklama yollar.
- REQUESTER rolü mevcut, RBAC genişlemesine gerek yok. Yeni public endpoint + captcha + rate-limit.
- 11 sektörde de işe yarar (havalimanı toilet, gemide kiracı şikayet, üretim hattı çevresi, vs.).

#### 3. Parts Availability at WO Creation
- WO açılırken atanan ekipmanın BOM'u kontrol edilir, stoğu olmayan parçalar uyarı verir.
- Mevcut BOM + Inventory primitive'leri var, sadece UI'a entegre edilecek.
- Mobile-friendly: "Bu parça stokta yok, sipariş vermek ister misin?" inline.

#### 4. Risk-Based PM Prioritization
- AI değil, formül-based: `risk_score = (failure_history × asset_criticality × downtime_cost) / mttf_remaining`
- Manager Pano'da "Bu hafta öncelik vermesi gereken 5 PM" widget.
- Maximo'da AI marketing var ama altında benzer formül.

#### 5. Class-Specific PMS Compliance Export
- Maritime için zorunlu — class society audit (DNV, ABS, Lloyd's Register) PDF export.
- Aviation için EASA/FAA, Energy için NERC CIP — adaptable schema.
- Mevcut Certificates + Compliance + Surveys modüllerini birleştirir.

#### 6. Personal Inbox (FC-05)
- Kullanıcıya atanmış: WO + handover notu + onay bekleyen + mention'lar tek listede.
- Mobile-first, BottomTabBar'da "Gelen Kutum" sekmesi.
- Linear/Notion pattern. Sahada saha teknisyeni için kritik.

#### 7. Weekly Digest Email
- Pazartesi sabah 09:00 her kullanıcıya: geçen hafta tamamlanan WO + bu hafta atanan + dikkat çağıran (gecikme, SLA breach).
- Email + opsiyonel Slack/Teams webhook.

#### 8. Triage Queue
- Gelen WR'lar (özellikle QR portaldan) yönetici inbox'ında. Kabul/reddet/atama tek mouse hareketi.
- MANAGER+ rolüne göre filtreli.

---

## Şartlı (Kaan kararı gerek)

| # | Feature | Şartlı neden | Soru |
|---|---------|--------------|------|
| S1 | **Voice-first Mobile (handover, WO update)** | AI cost + accuracy + UX karmaşıklığı | Whisper API maliyeti ($/dakika) kabul edilebilir mi? |
| S2 | **Auto-rotation rules (Vardiya V2)** | Vardiya Takibi MVP'den sonra | V1 onaylanırsa otomatik plana eklenir |
| S3 | **Predictive Overtime Risk (Vardiya V3)** | KVKK rıza akışı + bias risk | Conservative formül mü ML mi? |
| S4 | **Workflow Builder (Notion-style)** | Mevcut Checklist Builder ile overlap | V3'te incele, şimdi gerek yok |
| S5 | **Multi-Tenant Reporting (sub-org)** | Mevcut tenant/facility hiyerarşi yeterli mi? | Demo hesap testinde gözlemle |

---

## Icebox (Reddedilenler)

| # | Feature | Skor | Neden Reddedildi |
|---|---------|------|------------------|
| I1 | Smart Tag Mapping (OT/IoT auto-discovery) | 3/10 | Neryth software-only felsefesiyle çatışıyor (V6 CLAUDE.md) |
| I2 | No-Code Workflow Builder (Procedures) | 4/10 | Mevcut Checklist Builder + Survey ile %80 karşılanıyor |
| I3 | Sub-Org Reporting (Maximo-style) | 4/10 | Mevcut tenant/facility hiyerarşi yeterli |
| I4 | EHS/LMS bundle (UpKeep Nova adjacency) | 3/10 | Tek-SaaS model — ayrı ürün stratejisi reddedildi |
| I5 | Fleet Telematics integration (Veson) | 2/10 | Hardware dependency, V6 software-only |
| I6 | Inventory ABC Analysis | 5/10 | Niche (4 sektör), mevcut Stock Alerts ile %60 karşılanıyor |
| I7 | Asset Genealogy (parent-child asset tree) | 5/10 | Mevcut Facility hiyerarşi + WO asset link yeterli |
| I8 | Compliance Audit Wizard | 4/10 | Mevcut Compliance + Certificates ile overlap |
| I9 | Maintenance Cycle (Linear-style cycles) | 5/10 | Mevcut PM scheduler ile %70 overlap |
| I10 | Inline Comments on WO | 5/10 | Mevcut WO comment thread var |
| I11 | Slack-style Workflow automations | 4/10 | Email + webhook hook'lar yeterli; auto-action riski |
| I12 | Predictive Failure ML (asset-level) | 4/10 | V3+, AI cost + accuracy + data availability |
| I13 | AR (Augmented Reality) overlay | 2/10 | Hardware + niche + Neryth DNA dışı |
| I14 | Voice handover (Vardiya V3) | 5/10 | Whisper cost + KVKK ses kayıt rıza |
| I15 | Geofencing (Vardiya V2 default-on) | 5/10 | KVKK açık rıza zorunlu, default-on değil |
| I16 | Reservation/Booking (Asset reservation) | 4/10 | Niche (3 sektör), mevcut WO scheduler ile %50 overlap |
| I17 | E-signature on WO completion | 5/10 | DocuSign/Adobe Sign external; Neryth standalone signing complex |
| I18 | OCR receipt + invoice auto-import | 4/10 | Niche, Finance feature, V3+ |

---

## Roadmap Önerisi

### Now (0-30 gün) — Quick Wins
1. **Personal Inbox (FC-05)** — S effort, %60 saha teknisyeni için kritik
2. **QR Public WR Portal** — S effort, sales pitch'te etkili
3. **Parts Availability at WO** — S effort, mevcut primitive'lerle hızlı
4. **Weekly Digest Email** — S effort, retention için kritik

### Next (30-90 gün)
5. **Vardiya Takibi V1 MVP** — Detaylı plan: `SHIFT_TRACKING_PLAN.md`
6. **Sub-Work-Orders** — Maritime ve Manufacturing için kritik
7. **Triage Queue** — QR Portal'dan gelen WR akışını yönet
8. **Risk-Based PM Prioritization** — formül-based, AI değil

### Later (90+ gün)
9. **Class-Specific PMS Compliance Export** — Maritime sales boost
10. **Vardiya Takibi V2** — Auto-rotation + Geofence + STCW preset
11. **Maintenance Cycle iyileştirme** — Linear-style cycle
12. **Voice handover (Vardiya V3)** — Whisper integration, KVKK uyumlu

---

## Vardiya Takibi Master Plan

**Pointer**: `reports/conductor/feature/SHIFT_TRACKING_PLAN.md` (kalıcı doküman, her run iterative update)

### V1 MVP — 2-3 hafta (80-100 saat)
- ShiftTemplate, Shift, ShiftAssignment, ShiftHandover, OvertimeLog, ShiftConsent (6 Prisma model)
- Mobile clock-in/clock-out (GPS opsiyonel, default off — KVKK)
- Handover not zorunlu (vardiya kapanışında)
- Overtime auto-detect (clock-out - clock-in > planlı + manager onay inbox)
- Personnel Inbox entegrasyonu (FC-05 ile sinerji)

### V2 — 1-2 ay (160-200 saat)
- Auto-rotation rules (2 hafta gece / 2 hafta gündüz pattern)
- Geofence clock-in (KVKK açık rıza ekranı)
- Swap requests (peer-to-peer onay)
- WO → Shift binding (otomatik atama önerisi)
- TR yasal alarm panosu (haftalık 45h, 11h dinlenme, 6.gün dinlenmesi)
- Maritime STCW preset (24h içinde 10h dinlenme, 7 gün içinde 77h)

### V3 — 3-6 ay (300-400 saat)
- Forecast & coverage (4 hafta boşluk tahmini)
- Predictive overtime risk
- Payroll export (SGK uyumlu CSV/PDF)
- Sector packs (STCW + FTL + LOTO)
- Mola yönetimi (push notification + kayıt)
- Voice handover (Whisper)

### KVKK + SGK uyumu — somut maddeler
1. **Açık rıza** — Geofence ve gerçek konum tracking için kullanıcı açık rızası (revocable).
2. **Veri minimizasyonu** — Konum sadece clock-in anında, sürekli tracking yok.
3. **5-yıl retention** — Vardiya kayıtları 5 yıl saklanır (SGK denetim periyodu).
4. **VERBIS** — Kişisel veri envanterine "Çalışan vardiya bilgisi" eklenir.
5. **45 saat haftalık** — Aşımda manager dashboard'da kırmızı alarm.
6. **11 saat dinlenme** — Ardışık vardiyalar arası min 11 saat.
7. **Hafta tatili** — 6 gün üst üste çalışma sonra zorunlu dinlenme.
8. **Yasal mola** — 7.5sa altında 30dk, 7.5sa üstünde 1h.
9. **Gece çalışması** — 22:00-06:00 arası sınırlı, 18 yaş altı yasak.
10. **Hamile/yeni anne koruma** — Gece vardiyası reddetme hakkı.

---

## Açık Kararlar

### Karar D-FS-01 — Vardiya Takibi V1 onayı

**Soru**: Vardiya Takibi V1 MVP'yi (2-3 hafta) **Now** olarak başlatalım mı?

**Bağlam**:
- V1 spec hazır (6 model + KVKK + UI flow)
- Mevcut Personnel + Facility + RBAC primitive'leri yeterli (yeni RBAC kuralı gerek yok)
- Personnel Inbox (FC-05) ile sinerji — paralel implement edilebilir
- TR yasal compliance V1'de partial (sadece overtime detect), full V2'de

**Seçenekler**:
- A. Şimdi V1 başlat — neryth_fixer + neryth_analyst delege
- B. Beta feedback toplamadan beklet — kullanıcılar gerçekten ister mi sonra karar
- C. Personnel Inbox (FC-05) önce ship et, sonra Vardiya — bağımlılık doğru sıraysa

**Conductor tavsiyesi**: **Seçenek C** — FC-05 önce (S effort, 1-3 gün), Vardiya V1 ona bağlanır. Toplam 2-3 hafta yerine 4 hafta ama mimari daha doğru.

**Kaan kararı**: bekliyor.

### Karar D-FS-02 — Quick win bundle (FC-05 + QR + Parts + Digest)

**Soru**: 4 quick win'i (Personal Inbox, QR Portal, Parts at WO, Weekly Digest) tek bundle paket olarak Now (0-30 gün) implement edelim mi?

**Bağlam**:
- Hepsi S effort (her biri 1-3 dev day)
- Hepsi mevcut primitive'lerle yapılabilir
- Mobile-first
- Total: ~10-14 dev day

**Conductor tavsiyesi**: **EVET** — bundle paket. Sales pitch + retention için kombine etki yüksek. neryth_fixer delege.

**Kaan kararı**: bekliyor.

---

## Conductor Output

```json
{
  "report_path": "reports/conductor/feature/2026-05-13_02-30/SUMMARY.md",
  "delta_summary": "5 scout × 31 kandidat → 8 ÖNERİLEN + 5 ŞARTLI + 18 ICEBOX. Top 3 ROI quick win: QR Portal + Personal Inbox + Parts at WO (hepsi S effort, 11 sektör). Vardiya Takibi V0→V1 spec tamamlandı (6 Prisma model + KVKK/SGK 10 madde + 3-faz roadmap 540-700sa). 2 decision pending: Vardiya V1 timing + Quick win bundle approval.",
  "decisions_added": [
    {
      "id": "fs-shift-v1-timing",
      "track": "feature_scout",
      "severity": "P2",
      "question": "Vardiya Takibi V1 MVP'yi (2-3 hafta) şimdi başlatalım mı, yoksa Personal Inbox (FC-05) önce ship edip Vardiya V1'i ona bağlanır mı?"
    },
    {
      "id": "fs-quickwin-bundle",
      "track": "feature_scout",
      "severity": "P2",
      "question": "4 quick win'i (Personal Inbox + QR Portal + Parts at WO + Weekly Digest) tek bundle olarak Now (0-30 gün) implement edelim mi?"
    }
  ],
  "shift_iteration": "V0 → V1 (initial spec)",
  "promoted_to_roadmap": ["Personal Inbox", "QR WR Portal", "Parts at WO", "Weekly Digest", "Sub-WO", "Vardiya V1 MVP", "Triage Queue", "Risk-Based PM"],
  "icebox_added": 18
}
```
