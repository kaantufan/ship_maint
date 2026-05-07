# Neryth V7.1 — Sektörel Terminoloji & Navigasyon Matrisi
**Hedef:** Her sektör için kullanılacak terim seti, sidebar item label'ları, dashboard KPI başlıkları ve sektörel modüller. Implementasyon sırasında bu matris **single source of truth** olacak.

---

## 1. 11 Sektör — Birincil Terim Seti

| # | Sector code | TR (Sektör) | facility (TR) | facility (EN) | facilities (TR) | facilities (EN) | system (TR) | part (TR) | workOrder (TR) | technician (TR) | "Container" metaforu |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | `DEFAULT` | Genel | Tesis | Facility | Tesisler | Facilities | Sistem | Ekipman | İş Emri | Teknisyen | — |
| 2 | `MARITIME` | Denizcilik | Gemi | Vessel | Filo | Fleet | Sistem | Donanım | Görev | Mürettebat | Filo |
| 3 | `AVIATION` | Havacılık | Uçak | Aircraft | Filo | Fleet | Sistem | Komponent | Görev | Teknisyen | Filo |
| 4 | `MANUFACTURING` | Üretim | Fabrika | Plant | Fabrikalar | Plants | Üretim Hattı | Makine | İş Emri | Bakım Teknisyeni | Üretim Tesisleri |
| 5 | `FACILITY_MANAGEMENT` | Tesis Yönetimi | Bina | Property | Binalar | Properties | Bölge | Varlık | İş Emri | Teknisyen | Portfolyo |
| 6 | `TRANSPORTATION` | Lojistik | Araç | Vehicle | Filo | Fleet | Sistem | Parça | Servis Emri | Tamirci | Filo |
| 7 | `ENERGY` | Enerji | Santral | Station | Santraller | Stations | Ünite | Donanım | İş Emri | Saha Mühendisi | Şebeke |
| 8 | `TELECOMMUNICATIONS` | Telekom | Saha | Site | Sahalar | Sites | Ağ | Donanım | Talep | Saha Teknisyeni | Şebeke |
| 9 | `AGRICULTURE` | Tarım | Çiftlik | Farm | Çiftlikler | Farms | Bölüm | Ekipman | İş Emri | Operatör | Arazi |
| 10 | `CONSTRUCTION` | İnşaat | Şantiye | Project Site | Şantiyeler | Project Sites | Bölge | Ekipman | İş Emri | Operatör | Proje |
| 11 | `WATER_WASTEWATER` | Su & Atık Su | Tesis | Plant | Tesisler | Plants | Süreç | Donanım | İş Emri | Operatör | Şebeke |

**Not:** "fleet" terimi yalnızca `MARITIME / AVIATION / TRANSPORTATION` sektörlerinde anlamlı; diğer sektörlerde `/fleet` route gizlenir, `term.fleet` kullanılmaz.

---

## 2. Locale-Aware Override — i18n key namespace tasarımı

`useTerminology` hook'u zaten `terminology.sectors.<SECTOR>.<term>` formatında lookup yapıyor. Aşağıdaki tablo TR locale için **tüm 11 sektör × 11 anahtarın** doldurulması gereken değerleri gösterir. EN/DE/ES/RU/ZH locale'leri de aynı şemayı takip eder.

```
terminology.sectors.<SECTOR>.{ facility | facilities | system | systems | part | parts | workOrder | workOrders | technician | technicians | maintenance }
```

### TR locale örneği (yazılacak)

```json
{
  "terminology": {
    "facility":   "Tesis",
    "facilities": "Tesisler",
    "system":     "Sistem",
    "systems":    "Sistemler",
    "part":       "Ekipman",
    "parts":      "Ekipmanlar",
    "fleet":      "Filo",
    "workOrders": "İş Emirleri",
    "maintenance":"Bakım",

    "sectors": {
      "MARITIME": {
        "facility":"Gemi","facilities":"Filo","system":"Sistem","systems":"Sistemler",
        "part":"Donanım","parts":"Donanımlar","workOrder":"Görev","workOrders":"Görevler",
        "technician":"Mürettebat üyesi","technicians":"Mürettebat","maintenance":"Bakım"
      },
      "AVIATION": {
        "facility":"Uçak","facilities":"Filo","system":"Sistem","systems":"Sistemler",
        "part":"Komponent","parts":"Komponentler","workOrder":"Görev","workOrders":"Görevler",
        "technician":"Teknisyen","technicians":"Teknisyenler","maintenance":"Bakım"
      },
      "MANUFACTURING": {
        "facility":"Fabrika","facilities":"Fabrikalar","system":"Üretim Hattı","systems":"Üretim Hatları",
        "part":"Makine","parts":"Makineler","workOrder":"İş Emri","workOrders":"İş Emirleri",
        "technician":"Bakım Teknisyeni","technicians":"Bakım Ekibi","maintenance":"Bakım"
      },
      "FACILITY_MANAGEMENT": {
        "facility":"Bina","facilities":"Binalar","system":"Bölge","systems":"Bölgeler",
        "part":"Varlık","parts":"Varlıklar","workOrder":"İş Emri","workOrders":"İş Emirleri",
        "technician":"Teknisyen","technicians":"Teknisyenler","maintenance":"Bakım"
      },
      "TRANSPORTATION": {
        "facility":"Araç","facilities":"Filo","system":"Sistem","systems":"Sistemler",
        "part":"Parça","parts":"Parçalar","workOrder":"Servis Emri","workOrders":"Servis Emirleri",
        "technician":"Tamirci","technicians":"Tamirciler","maintenance":"Servis"
      },
      "ENERGY": {
        "facility":"Santral","facilities":"Santraller","system":"Ünite","systems":"Üniteler",
        "part":"Donanım","parts":"Donanımlar","workOrder":"İş Emri","workOrders":"İş Emirleri",
        "technician":"Saha Mühendisi","technicians":"Saha Mühendisleri","maintenance":"Bakım"
      },
      "TELECOMMUNICATIONS": {
        "facility":"Saha","facilities":"Sahalar","system":"Ağ","systems":"Ağlar",
        "part":"Donanım","parts":"Donanımlar","workOrder":"Talep","workOrders":"Talepler",
        "technician":"Saha Teknisyeni","technicians":"Saha Teknisyenleri","maintenance":"Bakım"
      },
      "AGRICULTURE": {
        "facility":"Çiftlik","facilities":"Çiftlikler","system":"Bölüm","systems":"Bölümler",
        "part":"Ekipman","parts":"Ekipmanlar","workOrder":"İş Emri","workOrders":"İş Emirleri",
        "technician":"Operatör","technicians":"Operatörler","maintenance":"Servis"
      },
      "CONSTRUCTION": {
        "facility":"Şantiye","facilities":"Şantiyeler","system":"Bölge","systems":"Bölgeler",
        "part":"Ekipman","parts":"Ekipmanlar","workOrder":"İş Emri","workOrders":"İş Emirleri",
        "technician":"Operatör","technicians":"Operatörler","maintenance":"Servis"
      },
      "WATER_WASTEWATER": {
        "facility":"Tesis","facilities":"Tesisler","system":"Süreç","systems":"Süreçler",
        "part":"Donanım","parts":"Donanımlar","workOrder":"İş Emri","workOrders":"İş Emirleri",
        "technician":"Operatör","technicians":"Operatörler","maintenance":"Bakım"
      },
      "DEFAULT": {
        "facility":"Tesis","facilities":"Tesisler","system":"Sistem","systems":"Sistemler",
        "part":"Ekipman","parts":"Ekipmanlar","workOrder":"İş Emri","workOrders":"İş Emirleri",
        "technician":"Teknisyen","technicians":"Teknisyenler","maintenance":"Bakım"
      }
    }
  }
}
```

EN/DE/ES/RU/ZH için aynı yapı kurulur (mevcut `sectorPresets.ts` zaten EN değerleri içeriyor; backend'den static export edilebilir).

---

## 3. Sidebar Navigasyon Registry — sektörel görünürlük matrisi

Her sektör için sidebar item'larının görünürlük + sıralama tablosu. `1` = göster, `0` = gizle, `★` = sektör-özel pinned (en üst sırada).

| Item | route | DEFAULT | MARITIME | AVIATION | MANUFACT. | FAC. MGMT | TRANSPORT. | ENERGY | TELECOM | AGRI | CONSTR. | WATER |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| Panel (Dashboard) | `/` | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 |
| İş Emirleri / Görevler / Talepler | `/work-orders` | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 |
| Bakım | `/maintenance` | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 |
| SLA | `/slas` | 1 | 1 | 1 | 1 | 1 | 1 | 1 | ★ | 1 | 1 | 1 |
| Kontrol Listeleri | `/checklists` | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 |
| Filo (sektör koşullu) | `/fleet` | 0 | ★ | ★ | 0 | 0 | ★ | 0 | 0 | 0 | 0 | 0 |
| Tesisler / Gemiler / Fabrika / ... | `/facilities` | 1 | 0 (Filo'ya entegre) | 0 (Filo'ya entegre) | 1 | 1 | 0 | 1 | 1 | 1 | 1 | 1 |
| Envanter | `/inventory` | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 |
| Tedarikçiler | `/suppliers` | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 |
| Satın Alma Emirleri | `/purchase-orders` | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 |
| Kılavuzlar | `/manuals` | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 |
| Sertifikalar | `/certificates` | 0 | ★ | ★ | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| Anketler / Surveys | `/surveys` | 0 | ★ | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| Uyumluluk | `/compliance` | 0 | ★ | ★ | 0 | 0 | 0 | ★ | 0 | 0 | 0 | ★ |
| Raporlar | `/reports` | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 |
| Personel / Mürettebat / Operatör | `/personnel` | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 |
| Ayarlar | `/settings` | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 |

**Sidebar group başlıkları (TR):**
- "ANA MENÜ" (Operations)
- "VARLIKLAR" (Assets)
- "REFERANS" (Reference) — Sertifikalar/Anketler/Uyumluluk
- "ANALİZLER" (Insights) — Raporlar
- "YÖNETİM" (Management) — Personel, Ayarlar

**Sektörel sidebar nüansları:**
- `MARITIME / AVIATION`: Filo + Sertifikalar pin'lenir; "Tesisler" yerine Filo detayı kullanılır.
- `MANUFACTURING`: Fabrikalar üst sıraya çıkar; sertifika/anket/uyumluluk gizli.
- `ENERGY / WATER_WASTEWATER`: Uyumluluk pin (regülasyon ağırlıklı).
- `TELECOMMUNICATIONS`: SLA pin'lenir; "Talepler" terminolojisi work-order yerine kullanılır.
- `AGRICULTURE / CONSTRUCTION`: Sertifika/anket gizli; "Çiftlikler"/"Şantiyeler" anchor.

---

## 4. Dashboard KPI Kart Matrisi (4 kart × 11 sektör)

| Sector | KPI 1 | KPI 2 | KPI 3 | KPI 4 |
|---|---|---|---|---|
| DEFAULT | Toplam Tesis | Aktif İş Emirleri | Kritik Uyarılar | Tesis Sağlığı |
| MARITIME | Toplam Gemi | Aktif Görevler | Yaklaşan Sertifikalar | Filo Sağlığı |
| AVIATION | Toplam Uçak | Aktif Görevler | Yaklaşan Sertifikalar | Filo Sağlığı |
| MANUFACTURING | Toplam Fabrika | Aktif İş Emirleri | Kritik Uyarılar | OEE % |
| FACILITY_MANAGEMENT | Toplam Bina | Aktif İş Emirleri | Bekleyen Talepler | Tesis Sağlığı |
| TRANSPORTATION | Toplam Araç | Aktif Servis Emirleri | Servis Vadesi Geçen | Filo Hazırlığı |
| ENERGY | Toplam Santral | Aktif İş Emirleri | Kritik Alarm | Şebeke Uptime % |
| TELECOMMUNICATIONS | Toplam Saha | Açık Talepler | SLA Risk | Ağ Uptime % |
| AGRICULTURE | Toplam Çiftlik | Aktif İş Emirleri | Mevsimsel Görev | Ekipman Hazırlığı |
| CONSTRUCTION | Toplam Şantiye | Aktif İş Emirleri | Saha Riskleri | Ekipman Hazırlığı |
| WATER_WASTEWATER | Toplam Tesis | Aktif İş Emirleri | Regülasyon Vadesi | Süreç Uptime % |

**KPI hesaplaması — backend:**

`GET /api/dashboard/stats?facilityId=...&sector=...` çağrısı sektör-aware response döner:

```json
{
  "kpis": [
    { "id": "facilityCount", "label_key": "dashboard.kpi.facilityCount", "value": 12, "icon": "Building2", "trend": { "value": 2, "label_key": "dashboard.kpi.trend.vsLastMonth" } },
    { "id": "activeWorkOrders", "label_key": "dashboard.kpi.activeWorkOrders", "value": 47, "icon": "Wrench", "trend": ... },
    { "id": "sectorSpecific1", "label_key": "dashboard.kpi.criticalAlerts", "value": 3, "icon": "AlertTriangle" },
    { "id": "healthScore", "label_key": "dashboard.kpi.healthScore", "value": 87, "format": "percent", "icon": "Activity" }
  ]
}
```

Frontend `useTerminology` ile başlığı çözer; `trend.label_key` da i18n locale'inden çekilir. Hardcoded "Toplam Gemi" kaldırılır.

**Sektörel KPI hesabı (backend):**
- `MANUFACTURING.OEE`: `(availability × performance × quality)` — gerekli alanlar yoksa stub yerine `null` döndür, frontend "veri yok" göster.
- `ENERGY.uptime`: son 30 gün boyunca facility-level outage toplamından % uptime.
- `TELECOMMUNICATIONS.networkUptime`: SLA breach'siz site oranı.
- `MARITIME.fleetHealth`: aktif sertifika/survey vadesi geçmemiş gemi oranı.

---

## 5. Dashboard Widget Composition Registry

Mevcut widget'lar: `CostTrend`, `DailyTasksList`, `FleetHealthMap`, `PredictionCards`, `SLAPerformanceBar`, `SensorLiveChart`, `StockAlerts`, `WorkOrderStatusPie`.

| Widget | DEFAULT | MARITIME | AVIATION | MANUFACT. | FAC.MGMT | TRANSP. | ENERGY | TELECOM | AGRI | CONSTR. | WATER |
|---|---|---|---|---|---|---|---|---|---|---|---|
| KPI Strip (4 cards) | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| MaintenanceCalendar | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| LastActions / RecentActivity | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| ActionCenter (pending approvals) | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| WorkOrderStatusPie | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| StockAlerts | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| **FleetHealthMap** (rename → FacilityHealthMap) | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| **CostTrend** | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| **SLAPerformanceBar** | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ★ | ✓ | ✓ | ✓ |
| **OEEDashboard** (new) | – | – | – | ★ | – | – | – | – | – | – | – |
| **CertificatesExpiring** (new) | – | ★ | ★ | – | – | – | ★ | – | – | – | ★ |
| **NetworkUptimeBoard** (new) | – | – | – | – | – | – | ★ | ★ | – | – | – |
| **SeasonalTaskBoard** (new) | – | – | – | – | – | – | – | – | ★ | – | – |
| **ProjectMilestones** (new) | – | – | – | – | – | – | – | – | – | ★ | – |
| **ComplianceStatus** (new) | – | ✓ | ✓ | – | – | – | ✓ | – | – | – | ✓ |
| **PredictionCards** (V8) | – | – | – | – | – | – | – | – | – | – | – |
| **SensorLiveChart** | – | – | – | – | – | – | – | – | – | – | – |

★ = sektör için öne çıkan, üst kısma yerleşir.  
PredictionCards/SensorLiveChart V6'da pasif (V7'de henüz hardware/AI tetikleyici yok).

---

## 6. Setup Checklist sektörel adımları

`SetupChecklist.tsx` zaten `useTerminology` kullanıyor ama steps sektöre göre farklılaşmıyor. v7.1'de:

| Adım | DEFAULT | MARITIME | MANUFACT. | TELECOM | AGRI | ENERGY |
|---|---|---|---|---|---|---|
| 1 | İlk Tesis | İlk Gemi | İlk Fabrika | İlk Saha | İlk Çiftlik | İlk Santral |
| 2 | İlk Personel | İlk Mürettebat üyesi | İlk Bakım Teknisyeni | İlk Saha Teknisyeni | İlk Operatör | İlk Saha Mühendisi |
| 3 | İlk Ekipman | İlk Donanım | İlk Makine | İlk Donanım | İlk Ekipman | İlk Donanım |
| 4 | İlk İş Emri | İlk Görev | İlk İş Emri | İlk Talep | İlk İş Emri | İlk İş Emri |
| 5 | İlk SLA | İlk SLA | İlk SLA | **İlk SLA** (zorunlu) | İlk SLA | İlk SLA |

Diğer 5 sektör için aynı şablon uygulanır (terminology matrisinden türetilir).

---

## 7. Quick Actions Bar sektörel sıralama

| Sektör | Hızlı işlem 1 | Hızlı işlem 2 | Hızlı işlem 3 |
|---|---|---|---|
| DEFAULT | Tesisler | Bakım | Envanter |
| MARITIME | Filo | Görevler | Sertifikalar |
| AVIATION | Filo | Görevler | Sertifikalar |
| MANUFACTURING | Fabrikalar | Bakım | Envanter |
| FACILITY_MANAGEMENT | Binalar | İş Emirleri | Talepler |
| TRANSPORTATION | Filo | Servis Emirleri | Envanter |
| ENERGY | Santraller | Bakım | Uyumluluk |
| TELECOMMUNICATIONS | Sahalar | Talepler | SLA |
| AGRICULTURE | Çiftlikler | Mevsimsel | Envanter |
| CONSTRUCTION | Şantiyeler | İş Emirleri | Ekipman |
| WATER_WASTEWATER | Tesisler | Bakım | Uyumluluk |

---

## 8. Modül-Sektör İçerik Şablonları (örnek)

### MARITIME — Sertifika tipleri (defaultPreset)
ISM, ISPS, MLC, IOPP, Sınıflandırma Belgesi, Bayrak Devlet Belgesi, Crew Certs.

### AVIATION — Sertifika tipleri
Type Certificate, Airworthiness, MEL, MRO, ICAO, Pilot Certs.

### ENERGY — Sertifika & Uyumluluk
ISO 45001, ISO 14001, OHSAS, NERC CIP (US), ENTSOE (EU), Çevresel İzin, Lisans.

### MANUFACTURING — Bakım tipleri
Preventive (PM), Predictive (PdM), Corrective, Shutdown, Emergency, FMEA.

### TELECOMMUNICATIONS — Talep tipleri
Field Visit, Power Outage, Hardware Swap, Antenna Adjustment, Fiber Cut.

### AGRICULTURE — Mevsimsel görev şablonları
Pre-season Inspection, Harvest Mode, Off-season Storage, Pest Control Service.

(diğer 4 sektör için aynı detayda eklenir)

---

## 9. Onay Soruları

Aşağıdaki kararlar için onayını alacağım:

1. **Locale namespace yaklaşımı**: `terminology.sectors.<SECTOR>.<key>` (mevcut yapı, genişletilecek) — kabul mü?
2. **`fleet` terimi**: Sadece MARITIME/AVIATION/TRANSPORTATION'da göster, diğerlerinde tamamen kaldır — kabul mü?
3. **Dashboard backend response**: Generic `kpis: [...]` array'i (sektör-aware) yerine eski flat field düzenini koruyup frontend'de sector-switch yapma — hangisi?
4. **MARITIME tesis yönetimi**: "Tesisler" yerine "Filo" altında gemi listesi — yani `/facilities` route'u Maritime'da gizli, `/fleet` Maritime detay sayfası olur. Kabul mü?
5. **Sektör değişiminde sayfa yeniden yükleme**: Switcher seçimi sonrası sayfa hash + invalidate query, soft reload — kabul mü?
6. **Sektör-spesifik yeni widget'lar (OEEDashboard, NetworkUptimeBoard, vb.)**: V7.1'de iskelet (mock data) ekleyip V7.2'de gerçek backend bağlantısı mı, yoksa V7.1'de tam mı?
