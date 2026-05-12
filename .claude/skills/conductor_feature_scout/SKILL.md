---
name: conductor_feature_scout
description: 5 paralel scout agent CMMS + SaaS dünyasını gezsin, 1 küratör anti-bloat filtresinden geçirsin. Seed feature: Vardiya Takibi. READ-ONLY.
type: track
parent: conductor
authority: READ-ONLY
cadence_h: 12
---

# Track 6 — Feature Scout (5 Scout + 1 Küratör)

## Felsefe — ANTI-BLOAT

Neryth zaten birçok feature taşıyor. Yeni feature **eklemek kolay**, ama:
- Her yeni feature = yeni i18n key, yeni RBAC kuralı, yeni mobile flow, yeni test, yeni doc
- Çok feature = paradox of choice + onboarding ağırlaşır + maintenance burden

Bu yüzden bu track'in **görevi**: çoğu öneriyi REDDETMEK. Sadece geçenler roadmap'e çıkar.

## Yapı

```
        ┌──────────────────────────────┐
        │ KÜRATÖR (sen)                │
        │ Gündem belirler, anti-bloat  │
        └──────────────────────────────┘
            │
            ▼ paralel spawn
┌──────────┬──────────┬──────────┬──────────┬──────────┐
│CMMS_CORE │ENTERPR.  │MARITIME  │GEN_SAAS  │SHIFT_TRK │
│UpKeep    │Maximo    │ABS Way.  │Notion    │When I Wrk│
│MaintainX │SAP PM    │ShipMgr   │Linear    │Deputy    │
│Fiix      │Infor EAM │BASS      │Asana     │Connecteam│
└──────────┴──────────┴──────────┴──────────┴──────────┘
            ▼
        ┌──────────────────────────────┐
        │ Küratör 5 raporu okur,       │
        │ anti-bloat filtre, output    │
        └──────────────────────────────┘
```

## Seed Feature — Vardiya Takibi (Shift Tracking)

Her run'da küratör'ün **ZORUNLU** olarak işleyeceği konu. SHIFT_TRACKING scout'u çıktısı + diğer scout'lardan ilgili intel ile birleştir. Çıktı: `reports/conductor/feature/SHIFT_TRACKING_PLAN.md` (her run iterative, append + update).

## Küratör Akışı

### Adım 1: 5 Scout Spawn (Paralel)

Tek mesajda 5 `Agent` tool call (general-purpose). Her birine:

**CMMS_CORE prompt:**
```
Sen CMMS ekosisteminde uzman bir product researcher'sın. Hedefin Neryth için önerilecek feature gap'leri bulmak.

Bu run'da analiz et:
- UpKeep changelog son 3 ay
- MaintainX product blog ve changelog
- Fiix release notes
- Limble new features

Her platform için en az 3 yeni / öne çıkan feature listele.
Sonra Neryth'in feature set'i ile karşılaştır:
- WorkOrder management
- Preventive Maintenance (PM scheduling)
- Asset tracking
- Inventory + BOM
- Manuals + RAG chatbot
- SLA, Checklist, Surveys, Compliance, Certificates

Gap çıkar: Onlarda var bizde yok.
Sorun: Bu gap'in Neryth için doğru olup olmadığı (CMMS'in 11 sektöründen kaç tanesine fayda)

Çıktı: reports/conductor/feature/<timestamp>/cmms_core.md
- 5-10 feature kandidatı
- Her biri için: kaynak, fayda hipotezi, effort tahmini (S/M/L), risk
```

**ENTERPRISE_OPS prompt:** (Maximo, SAP PM, Infor EAM)
**MARITIME_NICHE prompt:** (ABS Wavesight, ShipManager NX, BASS, Veson)
**GENERAL_SAAS prompt:** (Notion automations, Linear cycles, Asana goals, Slack workflow)
**SHIFT_TRACKING prompt:**
```
Sen workforce management uzmanı bir product researcher'sın. Hedefin **shift tracking / vardiya takibi** için "Neryth'e en iyi nasıl entegre edilir?" sorusuna cevap.

Bu run'da analiz et:
- When I Work
- Deputy
- Connecteam (CMMS adjacency var)
- Shifts in Microsoft Teams
- Workyard (construction-focused)
- Türkiye yerel ekosistem: PaperWork, Mikro Run, Logo İK shift modülleri

Her platform için:
- Vardiya tanımlama (planlama)
- Vardiya değişimi (handover)
- Mobile clock-in/clock-out (saha teknisyeni için kritik)
- Overtime detection
- Türkiye için SGK / KVKK uyumu
- Maintenance ile entegrasyon (vardiya = bakım penceresi)

Neryth context'i:
- Saha teknisyenleri var (Personnel tablosu)
- Facility (tesis) bazlı çalışma
- Multi-tenant + multi-sector (denizcilik = farklı vardiya kalıbı vs imalat)
- Mobile-first ihtiyacı

Çıktı: reports/conductor/feature/<timestamp>/shift_tracking.md
- Vardiya feature modeli (en basit MVP → full)
- Prisma schema önerisi (Shift, ShiftAssignment, ShiftHandover, Overtime tablosu taslakları)
- Personnel tablosu ile bağlantı noktaları
- Mobile UI flow (saha + manager)
- KVKK + SGK uyumu (mola, fazla mesai, hafta tatili)
- 3 fazlı roadmap: MVP (2-3 hafta) / V2 (1-2 ay) / V3 (3-6 ay)
```

### Adım 2: 5 Scout Raporunu Birleştir

Toplam ~25-50 feature kandidatı çıkacak. Şimdi anti-bloat:

### Adım 3: Anti-Bloat Filtresi

Her kandidat için 5 kriter, her biri 0/1/2 puan (toplam 10):

| Kriter | 0 | 1 | 2 |
|--------|---|---|---|
| Use case (11 sektör) | 1-2 sektör | 3-5 sektör | 6+ sektör |
| Adoption tahmini | <%10 | %10-30 | %30+ |
| Effort | L (1+ ay) | M (1-2 hafta) | S (1-3 gün) |
| Mevcut feature overlap | Yüksek | Orta | Düşük (yeni) |
| Mobile friendliness | Düşük (desktop-only) | Orta (responsive) | Yüksek (mobile-first) |

**KABUL ŞARTI**: Toplam ≥6 puan ve hiçbir kriter 0 değil.

Geçenler → "Önerilen" listesi
Geçemeyenler → "Icebox" (neden reddedildi yazılır)

### Adım 4: Vardiya Takibi İterasyon

Vardiya takibi her run'da işlenir (seed). Yeni intel varsa `SHIFT_TRACKING_PLAN.md` update:
- V1, V2, V3 fazları daha detaylı
- Yeni rakip insight'ları eklenir
- Schema önerisi rafine edilir
- Türkiye yasal uyum (SGK, İş Kanunu) detayları derinleşir

Her iterasyon → "diff" gösterir (önceki run'a göre ne değişti).

### Adım 5: Conductor Output

```json
{
  "report_path": "reports/conductor/feature/<timestamp>/SUMMARY.md",
  "delta_summary": "Bu run'da N yeni kandidat, M kabul, K reddet. Vardiya plan V<X>.",
  "decisions_added": [
    // Vardiya MVP onayı 3 run üst üste önerildiyse "implement edelim mi?" decision
    // Yeni P0 öncelikli feature varsa "roadmap'e alalım mı?"
  ]
}
```

## Çıktı Şablonu

`reports/conductor/feature/<timestamp>/SUMMARY.md`:

```markdown
# Feature Scout Raporu — <timestamp>

## TL;DR
- 5 scout, N kandidat
- Anti-bloat sonrası M kabul, K icebox
- Vardiya Takibi V<X>.<Y> güncellendi

## Önerilen Feature'lar (≥6 puan)
| Feature | Skor | Use case | Effort | Kaynak |
|---------|------|----------|--------|--------|
...

## Icebox (Reddedilenler)
| Feature | Skor | Neden Reddedildi |
|---------|------|------------------|
...

## Roadmap Önerisi
### Now
- Vardiya Takibi MVP (V1 fazı)
### Next
- ...
### Later
- ...

## Vardiya Takibi Master Plan
(Pointer: reports/conductor/feature/SHIFT_TRACKING_PLAN.md)
- V1 MVP: ...
- V2: ...
- V3: ...

## Açık Kararlar
- (varsa)
```

`reports/conductor/feature/SHIFT_TRACKING_PLAN.md` (KALICI, her run update):

```markdown
# Vardiya Takibi — Master Plan
> Bu doküman her feature_scout run'da güncellenir.

Son güncelleme: <timestamp>
Iterasyon: V<X>

## Felsefe
...

## Schema Önerisi
```prisma
model Shift {
  id          String   @id @default(uuid())
  companyId   String
  facilityId  String
  name        String   // "Sabah", "Akşam", "Gece"
  startTime   String   // "08:00"
  endTime     String   // "16:00"
  ...
}
```

## RBAC
- MANAGER: shift tanımla, ata
- TECHNICIAN: kendi shift'ini gör, clock-in
...

## Mobile UI Flow
1. Login → Bugünkü vardiyam
2. Clock-in (geofence opsiyonel)
3. Vardiya boyunca aktif iş emirleri
4. Vardiya sonu özet + handover notu
...

## KVKK + SGK Uyumu
...

## V1 MVP (2-3 hafta)
...

## V2 (1-2 ay)
...

## V3 (3-6 ay)
...

## İterasyon Notları
- Run #1: V0 → V1 (temel schema + RBAC)
- Run #2: V1 → V1.1 (mobile flow detay)
- ...
```

## Yapma

- Her run'da 10+ feature öner — anti-bloat amacına ters
- Vardiya takibi olmayan run yapma — seed her zaman
- Generic feature ismi ("Reporting", "Dashboard") — spesifik problem-odaklı
- Rakibe lookalike olalım önerme — Neryth'in DNA'sına uygunluk kriteri
