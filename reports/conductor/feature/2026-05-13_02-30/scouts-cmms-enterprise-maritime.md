# Feature Scout — CMMS + Enterprise + Maritime

**Track:** Feature Scout (Neryth Conductor — Layer 3)
**Tarih:** 2026-05-13 02:30
**Kapsam:** 3 scout × 5-10 kandidat = problem-odaklı, anti-bloat filtreli
**Sektör hedefi:** 11 Neryth sektörü (Default, Maritime, Aviation, Manufacturing, Facility, Transportation, Energy, Telecom, Agriculture, Construction, Water)

---

## Metodoloji

- **Web research:** 6 fetch (MaintainX changelog Apr 2026, UpKeep, IBM Maximo, ABS Wavesight, Limble/Fiix, DNV ShipManager + BASSnet).
- **Anti-bloat filtresi:** Her kandidat şu sorulara cevap vermek zorunda — (1) Hangi user-iş yapamıyor şu an? (2) i18n/RBAC/mobile/test burden, gelecek değerden büyük mü? (3) En az 3 sektör yararlanır mı, yoksa tek-sektör niche mi? (4) Neryth'in mevcut primitive'leri (WO, Asset, PM, BOM, Manuals, RAG) ile %70+ yapılabilir mi?
- **Lookalike yasağı:** "MaintainX bunu yapıyor, biz de yapalım" tek başına gerekçe değil. Spesifik problem cümlesi şart.
- **Effort tahmini:** S = 1-3 dev-day, M = 1-2 hafta, L = 1+ ay (analyst spec + fixer impl + UX + test + i18n + doc dahil).
- **Risk:** Tenant izolasyonu, RBAC genişlemesi, mobil çakışma, performans, AI cost, sektör drift.

---

## CMMS_CORE (UpKeep, MaintainX, Fiix, Limble)

### TL;DR

CMMS core rakipleri 2026'da iki yönde yoğunlaştı: (a) **sub-work-order / nested PM** ile karmaşık iş paketlerini parçalama, (b) **AI procedure suggestion + voice-first mobile** ile teknisyenin ekrana yazma yükünü azaltma. Limble/Fiix tarafında **QR-public-request portal** ve **asset hiyerarşi navigasyonu** olgunlaşmış durumda. UpKeep'in **Nova background agent** modeli — chatbot değil, programlı çalışan veri-temizleyici — yeni paradigma.

Neryth açısından **3 kandidat ÖNERİLEN, 3 REDDEDİLEN, 1 ŞARTLI**. Çoğu zaten kısmen var (RAG = manual chatbot; checklist builder + survey = procedure benzeri). Sub-WO ve QR-request en yüksek ROI. EHS/LMS/Fleet ayrı ürün stratejisi Neryth'in tek-SaaS modeli ile çelişir.

### Kandidatlar

#### 1. **Sub-Work-Orders (parent + children, ortak context)** — ÖNERİLEN

- **Kaynak:** MaintainX April 2026 changelog ("break large WOs into trackable sub-WOs that share context from parent; assignable to different teams/assets"). Limble'da da var.
- **Problem cümlesi:** Bir gemideki "Annual Dry-Dock" tek WO olarak açıldığında 40+ task tek liste — bazıları electrical ekibi, bazıları hull, bazıları engine. Şu anda Neryth'te tek WO içinde tüm checklist iç içe; ekip atama granular değil. Manufacturing'de "Line 3 quarterly overhaul" aynı sorun.
- **Fayda hipotezi:** Parent WO progress bar = sub-WO'ların ağırlıklı toplamı. Her sub-WO ayrı atama + ayrı SLA + ayrı çalışma saati. Manager parent açar, leader'lar sub-WO'ları farklı teknisyenlere dağıtır.
- **Effort:** M — 1-2 hafta. Schema'da `parentWorkOrderId` self-ref + cascade rules + UI tree view + progress aggregation service. Mevcut WO RBAC ve facility resolver yeniden kullanılabilir.
- **Risk:**
  - Sub-WO'da farklı facility/sector seçilirse tenant isolation'u kırılır. Constraint: sub-WO mutlaka parent'ın facility'sinde.
  - SLA breach kuralı: parent breach mi, herhangi bir child breach mi? Karar gerek.
  - Mobil UI'da nested liste karmaşık.
- **Neryth context:** Maritime (dry-dock, retrofit), Manufacturing (planned shutdown), Construction (multi-trade tasks), Energy (turbine overhaul). En az 4 sektör. Universal modül adayı.
- **Verdict:** Phase 4 sonrası, Phase 11 (post-V6) için scope.

---

#### 2. **QR-Driven Public Work Request Portal (no-login)** — ÖNERİLEN

- **Kaynak:** Limble — "stick QR on coffee machine or CNC lathe; anyone scans, simple form pops up: what's wrong, take photo, submit." UpKeep + MaintainX da benzer ama Limble friction en düşük.
- **Problem cümlesi:** Neryth'te şu an REQUESTER rolü var ama yine login + facility seçim + form gerekiyor. Bir gemi mürettebatı ya da fabrika operatörü "lavabo akıyor" demek için 4 ekran tıklıyor. Çoğu Requester hiç login olmuyor.
- **Fayda hipotezi:** Asset detay sayfasından QR generate → yazdır → varlığa yapıştır. Tarayan kişi public sayfaya düşer (subdomain: `request.neryth.com/{facility}/{asset}` veya signed URL). Form: ne sorun + foto + iletişim. Submit edince ASSET-prefilled WorkRequest oluşur, default facility manager'a düşer.
- **Effort:** S+ — 3-4 dev-day. QR endpoint var (cert/manual scan'de). Public route + rate limit + spam guard + image upload + tenant resolution via signed token. Mobil-first form (zaten ekosistemde var).
- **Risk:**
  - **Spam/DDoS** — anonim form, captcha veya signed-token expiry şart.
  - QR token kaybolursa facility içinden tenant leak yok ama spam vector.
  - Yapıştırılmış QR yıllarca yaşar — token expiration politikası gerek (rolling key).
- **Neryth context:** Tüm 11 sektör. Maritime'da mürettebat değişimi sürekli — QR rotate ihtiyacı yüksek. Facility (bina yönetimi) için killer feature (asansör arızası tarama → otomatik WR).
- **Verdict:** Phase 4 içinde küçük bir cep proje. ROI yüksek, çok yüksek.

---

#### 3. **AI Procedure Recommendation in Work Order** — ŞARTLI

- **Kaynak:** MaintainX April 2026 — "AI searches procedure library based on asset details, suggests relevant procedures, or generates new ones from scratch."
- **Problem cümlesi:** Teknisyen WO açıp "engine oil change MAN B&W 6S60ME-C" yazınca, hangi checklist'i kullanacağını manuel arar. RAG manual chatbot var ama checklist seçimi insanın işi.
- **Fayda hipotezi:** WO oluştururken `asset.model + asset.sector + WO.type` embedding eşleştirme → en yakın 3 checklist öner. "Use this template" tek-tık.
- **Effort:** M+ — 2 hafta. Embedding wiring zaten var (RAG için pgvector). Yeni endpoint: `POST /api/wo/suggest-procedure`. UX: WO modal'ında collapsible suggestion paneli. Test: ground-truth procedure-to-asset mapping seed gerek.
- **Risk:**
  - **AI false positive** — yanlış prosedür önermek = güvenlik riski (özellikle Maritime certificate, Energy lockout-tagout).
  - **Cost:** Her WO açılışında embedding query — gpt-4o-mini değil sadece embedding maliyeti var ama scale'de takip lazım.
  - Çeviri etkisi: TR/ZH'de procedure başlıkları farklı embed'lenebilir.
- **Neryth context:** Manufacturing, Energy, Maritime (procedure-heavy). Facility/Agriculture daha az fayda. **ŞARTLI** çünkü RAG manual chatbot zaten benzer fayda sağlıyor — kullanıcı sorunca öneriyor. Otomatik öneriye gerek var mı, telemetry ile öğrenilmeli.
- **Verdict:** Phase 7 sonrası, AI chatbot kullanım metrikleri toplandıktan sonra karar.

---

#### 4. **Nova-Style Background Data-Quality Agent** — REDDEDİLEN

- **Kaynak:** UpKeep Nova — "runs as background agent on schedule, flags data quality issues, generates WOs from technician notes."
- **Problem cümlesi:** Bilinmeyen. Şu an Neryth user'ları "data quality" derdi dile getirmedi.
- **Fayda hipotezi:** Eksik PM date, orphan asset, expired certificate gibi anomalileri sabah report'a düşürür.
- **Effort:** L — 1+ ay. BullMQ cron + AI inference scheduling + audit log surface + UI.
- **Risk:** AI usage cost (her tenant için her gün arka plan token harcaması), gürültülü uyarı yorgunluğu, RBAC karmaşıklığı (kim "data steward"?).
- **Neryth context:** Premature. Neryth daha küçük tenant tabanında — basit rapor + scheduled email yeterli. Reddedildi.
- **Verdict:** REJECT. Aynı problemi Phase 9 raporlama + scheduled task ile çöz, AI agent kurma.

---

#### 5. **Studio / No-Code Custom App Builder** — REDDEDİLEN

- **Kaynak:** UpKeep Studio — "anyone on your team build exactly the tools they need."
- **Problem cümlesi:** Yok. Multi-tenant SaaS'de tenant başına özel form builder = sonsuz support yükü.
- **Fayda hipotezi:** Tenant kendi formunu yapar.
- **Effort:** L+ — 2+ ay. Form schema engine + RBAC binding + DB migration tooling + test.
- **Risk:** Anti-bloat ihlali, support yükü patlaması, schema chaos.
- **Neryth context:** REJECT. Checklist Builder zaten bunun controlled subset'i. Genişletmek = sektör presetlerini kırar.
- **Verdict:** REJECT.

---

#### 6. **Parts Availability Check at WO Creation** — ÖNERİLEN

- **Kaynak:** MaintainX April 2026 — "Part Availability."
- **Problem cümlesi:** Teknisyen "filter değiş" WO'sunu açar, sahaya gider, filtre yok. Bir gün heba. Neryth'te BOM var ama WO açılırken parts stock check yapılmıyor.
- **Fayda hipotezi:** WO oluştururken eğer asset'in BOM'unda parça varsa, parça stock seviyesi inline gösterilir. "Below reorder threshold" warning.
- **Effort:** S+ — 4-5 dev-day. BOM query + stock service + WO modal UX + i18n.
- **Risk:** Düşük. Mevcut BOM + inventory primitive'leri yeterli. Birden fazla facility'de stock varsa hangisini sayıyoruz sorusu — kararı assignedFacility = stock facility olarak başlat.
- **Neryth context:** Manufacturing (parça ağırlıklı), Maritime (gemi onboard stock), Energy, Facility. 4+ sektör.
- **Verdict:** Phase 4 küçük commit. ROI yüksek.

---

#### 7. **Asset Hierarchy Navigation (parent ↔ child drill)** — ÖNERİLEN

- **Kaynak:** Fiix — "scan a Child asset, easily navigate up to Parent system to see upstream dependencies."
- **Problem cümlesi:** Gemi → Engine Room → Engine 1 → Cylinder 3 → Injector. Teknisyen injector'ı tararsa, bağlı oldu engine'i ve dolaylı gemiyi görmek isteyebilir. Neryth'te assets şu an düz (`facilityId` parent yerine).
- **Fayda hipotezi:** Asset'lerde `parentAssetId` self-ref. Detail page breadcrumb. WO'da "ilgili child asset'leri dahil et" toggle.
- **Effort:** M — 1 hafta. Schema migration + UI tree (mevcut shared component'lerden KanbanBoard pattern tekrar kullanılabilir) + RBAC (child asset gör = parent asset gör).
- **Risk:** Migration: mevcut tenant'larda asset hiyerarşi yok — opsiyonel field. Performans: derinlik 5+ olursa N+1 query.
- **Neryth context:** Maritime (gemi → sistem → komponent), Manufacturing (line → machine → station), Energy (substation → transformer → cell). Sektörel ama derin değer.
- **Verdict:** Phase 4 ya da 11. Önce Phase 4 bitsin, sonra hiyerarşi.

---

#### 8. **Voice-to-Work-Order on Mobile** — REDDEDİLEN

- **Kaynak:** UpKeep Nova voice-first commands.
- **Problem cümlesi:** "Eldivenli teknisyen yazamıyor" — geçerli ama Neryth'te bu sinyal yok.
- **Fayda hipotezi:** Sesli dikte → STT → WO description.
- **Effort:** M — 1-2 hafta. Mobile mic permission + STT API (Whisper or browser SpeechRecognition) + i18n (TR/ZH STT kalitesi düşük olabilir).
- **Risk:** Mobile-only, masaüstü kullanıcıya değer yok. STT TR kalitesi düşük. Browser permission UX.
- **Neryth context:** Niş. REJECT şimdilik. Phase 11+ değerlendirilebilir.
- **Verdict:** REJECT.

---

#### 9. **Smart Tag Mapping (OT data → assets)** — REDDEDİLEN

- **Kaynak:** MaintainX March 2026 — "AI auto-recommends mappings between machine tags and assets."
- **Problem cümlesi:** OT/SCADA entegrasyonu gerektirir. **Neryth software-only, hardware/sensor yok** (CLAUDE.md L1).
- **Verdict:** REJECT — felsefe çatışması.

---

## ENTERPRISE_OPS (Maximo, SAP PM, Infor EAM)

### TL;DR

Enterprise tarafında 2026'da iki büyük çekim noktası: (a) **Maximo Condition Insight + Predict** ile failure probability + RUL (Remaining Useful Life) skorlaması; (b) **risk-based maintenance scheduling** — PM'leri sabit interval değil, koşullu öncelik puanına göre yeniden sıralama. SAP PM ve Infor EAM tarafında **work permit & lockout-tagout** workflow'ları, **mobile inspection rounds**, **investment-grade asset costing** öne çıkıyor.

Neryth açısından enterprise feature'ların çoğu **fazla ağır** — IoT-merkezli, data-scientist-gerektiren. Ama 2 kandidat hafif versiyonda çekilebilir: **risk-based PM önceliği** (running hours + manual condition input ile) ve **work permit + LOTO**. Asset costing (TCO) zaten Reporting kapsamında planlandı (Phase 9), ayrı kandidat değil.

### Kandidatlar

#### 1. **Risk-Based PM Prioritization (lightweight)** — ÖNERİLEN

- **Kaynak:** IBM Maximo Predict — "failure probability, time-to-failure/RUL, end-of-life risk drive risk-based maintenance, parts planning, optimal scheduling."
- **Problem cümlesi:** Neryth PM şu an pure interval (every 500 RH, every 3 months). Aynı tarihte 12 PM düşerse hangisi önce? Şu an manuel veya FIFO. Manager şunu istiyor: "yüksek-risk asset'in PM'i otomatik önceliklendirilsin."
- **Fayda hipotezi:** Asset'e `criticality (1-5)` + son N work order'ın MTBF metrik'i. Score = criticality × (overdue_days + 1) × MTBF_inverse. PM listesi bu skor ile sıralı. AI/ML değil — formül-based.
- **Effort:** M — 1 hafta. Asset.criticality field + score service + dashboard widget + sort order in PM list. Backwards-compat (eski tenant'lar criticality=3 default).
- **Risk:** "AI" demeden çağırırsak güven verir; "AI predict" diye satarsak under-deliver ederiz. Marketing-engineering gap.
- **Neryth context:** Universal. Maritime (criticality zaten class society tarafından zorunlu), Energy, Manufacturing temel kullanıcı.
- **Verdict:** Phase 8 (Predictive AI) öncesi quick win. Sonra Phase 8'de ML ile genişletilebilir.

---

#### 2. **Work Permit + Lockout/Tagout (LOTO) Workflow** — ÖNERİLEN

- **Kaynak:** ABS Wavesight NS Maintenance Manager — "predefined risk assessment templates and permit tracking through single interface." SAP PM'de de standart.
- **Problem cümlesi:** Yüksek-risk işlerde (hot work, confined space, electrical isolation) WO açmadan önce permit gerekir, başlamadan önce isolation imzalanmalı. Şu an Neryth'te bu hiç yok — kullanıcılar manuel form veya kağıda yazıyor.
- **Fayda hipotezi:** WO type "hazardous" ise zorunlu permit pre-step: risk assessment checklist (sektör presetinden) → 1-2 approver imza → permit valid window (örn 8 saat). Süre dolarsa WO pause. LOTO için isolation point listesi + "energize edildi mi" sign-off.
- **Effort:** L — 3-4 hafta. Yeni `Permit` entity + state machine + signature flow + sektör presets (Energy LOTO Article 110, Maritime SOLAS Hot Work, Construction confined space). i18n ağır.
- **Risk:**
  - Sektör hukuki uyum (HSE/OSHA/SOLAS) — yanlış template = compliance riski. Disclaim shieldlı template'lar.
  - RBAC genişlemesi (PERMIT_ISSUER rolü?). 6 mevcut role ek attribute mı, yeni role mu? Karar gerek — attribute önerilir.
- **Neryth context:** Energy, Maritime, Construction, Manufacturing — büyük 4. Facility (FM) de fayda görür. 5 sektör.
- **Verdict:** Phase 4 sonrası, sektör-spesifik modül. ROI yüksek ama spec ağırlığı yüksek.

---

#### 3. **Asset Performance Trend (MTBF/MTTR widget)** — ÖNERİLEN

- **Kaynak:** IBM Maximo APM ve Infor EAM standart KPI'ları.
- **Problem cümlesi:** Kullanıcı "bu pompa son 6 ayda 5 kez arızalandı" gibi history özetini bir bakışta görmek istiyor. Şu an Neryth'te asset detail var ama trend yok.
- **Fayda hipotezi:** Asset detail page'de MTBF (mean time between failure) + MTTR (mean time to repair) son 12 ay grafik + 90/60/30 gün karşılaştırma. Tüm hesaplama backend, frontend sadece SVG render (mevcut chart component).
- **Effort:** M — 1 hafta. Service: WO history aggregation. UI: existing chart primitives. Test: zero-WO asset için "Insufficient data" empty state.
- **Risk:** Düşük. Yalnız okuma.
- **Neryth context:** Universal. Tüm sektörler. Bonus: Predictive AI (Phase 8) için ground-truth dataset olarak kullanılabilir.
- **Verdict:** Phase 4 / Phase 9 (Reporting). Quick win.

---

#### 4. **Vendor / Supplier Quote Comparison** — ŞARTLI

- **Kaynak:** ABS Wavesight NS Purchasing — "compare supplier quotes side-by-side; price + lead time differences."
- **Problem cümlesi:** Spare part satın alımında 3 satıcıdan teklif gelir, kullanıcı Excel'de karşılaştırır. Neryth'te BOM + supplier basic var ama RFQ yok.
- **Fayda hipotezi:** Part için RFQ create → 3 supplier'a email link → her supplier mini form'a fiyat + lead time girer → karşılaştırma tablosu + select winner → otomatik PO.
- **Effort:** L — 3-4 hafta. RFQ entity + supplier public link (no-login signed URL) + email service + comparison UI + audit. Email infra mevcut.
- **Risk:**
  - Supplier'lar Neryth user değil — public link spam/security riski.
  - Tek-satıcılı küçük tenant için overkill.
  - PO modülü yok şu an — bu kandidat PO'yu da gerektirir, scope creep.
- **Neryth context:** Maritime (kritik — supply chain karmaşık), Manufacturing, Construction. Diğerlerinde overkill.
- **Verdict:** ŞARTLI. Önce basic PO modülü gerekli. Phase 11+ veya enterprise tier feature olarak ertelenebilir.

---

#### 5. **Mobile Inspection Rounds (route-based)** — ÖNERİLEN

- **Kaynak:** Maximo Mobile Inspections + Infor EAM Rounds.
- **Problem cümlesi:** Maritime watchkeeper, manufacturing shift supervisor, facility manager — günde X kez aynı 10-20 asset'i sırayla gezip okuma alır. Şu an Neryth'te her okuma ayrı WO veya checklist — UX yüksek friction.
- **Fayda hipotezi:** "Round" entity = sıralı asset listesi + her asset için 1-3 reading field. Mobile UI: swipe-through, her asset 10 saniye veri girişi. Round tamamlanınca compact rapor + threshold ihlali varsa otomatik WO.
- **Effort:** M — 2 hafta. Round entity + sequence + reading entity + mobile-first UI + threshold rules + auto-WO. Mevcut Checklist Builder'dan farklı çünkü route + sequence + auto-WO trigger.
- **Risk:** Checklist Builder ile overlap algısı — açık dokümante etmek lazım: Checklist = WO-içi adımlar; Round = WO-dışı periyodik tur.
- **Neryth context:** Maritime (engine room rounds — zorunlu SOLAS), Manufacturing (shift handover), Energy (substation rounds), Facility (security/maintenance walks), Water (pump station tours). 5+ sektör.
- **Verdict:** Phase 4 sonrası dalga 2. Yüksek değer.

---

#### 6. **Sub-Organization / Global Reporting** — REDDEDİLEN

- **Kaynak:** MaintainX Global Report Builder; SAP PM cross-plant.
- **Problem cümlesi:** Multi-tenant SaaS olarak Neryth'te zaten her tenant = bir org. "Sub-org" Neryth modelinde facility'e tekabül ediyor.
- **Fayda hipotezi:** Yok — Reporting (Phase 9) zaten facility filter + tenant aggregate raporlama içeriyor.
- **Risk:** Tenant-of-tenants hierarchy = isolation risk. REJECT.
- **Verdict:** REJECT. Mevcut tenant + facility hiyerarşisi yeterli.

---

#### 7. **Investment Decision Support (replace vs repair)** — REDDEDİLEN

- **Kaynak:** Maximo APM "end-of-life risk."
- **Problem cümlesi:** "Bu pompayı tamir mi etsem, yenisini mi alsam?" finansal soru.
- **Fayda hipotezi:** TCO + repair cost + downtime + RUL → recommendation.
- **Effort:** L — full cost model gerektirir.
- **Risk:** Asset financial data Neryth'te şu an yok. Bunu kurmak = ayrı modül.
- **Neryth context:** Premature. Phase 9 raporlama temelini at, sonra bak.
- **Verdict:** REJECT şimdilik.

---

## MARITIME_NICHE (ABS Wavesight, ShipManager NX, BASS, Veson)

### TL;DR

Maritime niş yazılımlar **3 entegre alan etrafında dönüyor**: (1) **Class compliance + certificate lifecycle** — gerçek-zamanlı survey takibi, expiry notifications, document chain audit; (2) **Crew management + rotation + payroll** — Neryth scope dışı şu an (sadece personnel basic var); (3) **Procurement + supplier chain integration** — Procureship gibi marketplace bağlantıları.

ABS Wavesight Nautical Systems Mobile (5 role-specific app) maritime'da mobile-first paradigması koyuyor — Neryth zaten mobile-first hedeflediği için bu doğru yön. DNV ShipManager Technical PMS klasik — sıkı class-society compliance. BASSnet integrated ERP.

Neryth Maritime sektörü için **2 ÖNERİLEN, 2 ŞARTLI, 2 REDDEDİLEN**. Class compliance pillar feature ama mevcut Certificate modülünden genişletilebilir. Crew management modülü = ayrı scope (HR-bitişik), şimdilik out.

### Kandidatlar

#### 1. **Class Survey & Certificate Lifecycle Dashboard** — ÖNERİLEN

- **Kaynak:** ABS Wavesight NS — "Maintenance Manager delivers adaptive scheduling, predefined risk assessment templates and permit tracking." DNV ShipManager Technical "PMS for class compliance."
- **Problem cümlesi:** Mevcut Neryth Certificate modülü dosya store ediyor + expiry tracking var. Ama class society survey'leri (Annual, Intermediate, Special, Docking) timeline'ı yok. Surveyor ziyareti öncesi hangi maintenance yapılmalı, hangi defekt closure'ı şart? Şu an manuel.
- **Fayda hipotezi:** "Class Calendar" widget: gemi başına 5-yıllık survey cycle (Annual × 4 + Special × 1) grafik. Her survey'e açık WO/defect/certificate linkleyebilirsin. Survey'den 90 gün önce open-items uyarısı. Surveyor PDF export.
- **Effort:** M+ — 2-3 hafta. Survey entity + cycle template (her flag/class farklı — ABS, DNV, LR, BV, RINA, NK presets) + linker UI + report PDF.
- **Risk:**
  - Class society template'ları telif/IP — kendi-yorum şart, doğrudan kopyalama riski.
  - Sektör-spesifik (sadece Maritime). Diğer sektörlere fayda yok = i18n + UX maintenance yükü Maritime tenant başına bölünür, satış argümanı kuvvetli.
- **Neryth context:** Maritime özel. Aviation'da analog (airworthiness directive cycle) — preset değiştirilerek reuse. 2 sektör.
- **Verdict:** Phase 4 Maritime preset güçlendirme. Critical for Maritime market fit.

---

#### 2. **Drydock / Major Overhaul Project Mode** — ÖNERİLEN

- **Kaynak:** ABS Wavesight NS Mobile — "drydock management." BASSnet drydock module.
- **Problem cümlesi:** Drydock = 2-6 hafta, 200-1000 task, multi-vendor, multi-yard. Şu an Neryth'te bu tek bir WO veya bir sürü ayrı WO. Maliyet takibi, takvim, vendor entry, defect-list-import — hepsi manuel.
- **Fayda hipotezi:** Project entity = drydock specifik view. Defect list import (Excel/PDF), her item → child WO. Yard quote tracking. Daily progress photo upload. Final report PDF.
- **Effort:** L — 4-5 hafta. Project entity + Excel import + defect linker + photo gallery + cost rollup + PDF export.
- **Risk:**
  - Sub-WO feature ile büyük overlap. Sub-WO önce gelirse drydock = sub-WO + drydock-specific UI overlay. Bağımlılık.
  - Çok niş — sadece Maritime + Construction (turn-around).
- **Neryth context:** Maritime kritik. Construction major project benzeri. 2 sektör.
- **Verdict:** Sub-WO sonrası, Phase 11+. Wait for sub-WO foundation.

---

#### 3. **Crew Certificate & Sea-Service Tracking** — ŞARTLI

- **Kaynak:** DNV ShipManager Crewing, BASSnet Crew Management.
- **Problem cümlesi:** Maritime'da her mürettebat üyesinin STCW certificate'ları, medical, training expiry'leri var. Şu anki Neryth Personnel basic — facility assignment + role var, sertifika tracking yok.
- **Fayda hipotezi:** Personnel detail'e certificate list + expiry + document upload + auto-notify pre-expiry. Sea-service log: hangi gemide ne zaman çalıştı.
- **Effort:** M — 2 hafta. Personnel cert sub-entity + upload + notification. Mevcut Certificate modülünden kavram tekrar kullanılır (asset-bağlı yerine person-bağlı).
- **Risk:**
  - HR/payroll boundary — Neryth HRMS olmayacak, açık tutmak lazım.
  - GDPR/KVKK — kişisel doküman. Cybersec audit gerek.
  - Diğer sektörlere genişletme: Manufacturing operator certifications, Aviation pilot license, Energy electrician license. Aslında universal olur.
- **Neryth context:** ŞARTLI. Eğer "Person Certificate" universal yaparsak (Aviation, Energy, Construction operator licenses) — high value. Sadece Maritime için yapılırsa niş.
- **Verdict:** Universal modül olarak yapılırsa ÖNERİLEN. Maritime-only ise ertelenir.

---

#### 4. **Voyage / Trip Tracking (light)** — ŞARTLI

- **Kaynak:** Veson IMOS voyage management. Veson scope much bigger but light version maybe applicable.
- **Problem cümlesi:** Maritime "running hours" şu an manuel girilen. Voyage başlangıç/bitiş context'i olsa, RH otomatik delta hesaplanır + voyage-bound fuel/consumption raporu mümkün.
- **Fayda hipotezi:** Voyage entity: departure/arrival port + start/end RH + simple consumption fields. WO'lar voyage'a etiketlenebilir → "bu yolculukta ne arıza oldu" raporu.
- **Effort:** M — 1-2 hafta.
- **Risk:**
  - Veson territory'sine girer — kullanıcı "fuel optimization" beklerse hayal kırıklığı.
  - Sadece Maritime + Transportation (fleet voyage benzeri).
- **Neryth context:** ŞARTLI. Transportation sektörü için de fayda (truck trip log). Hafif tutulursa OK.
- **Verdict:** ŞARTLI — Phase 11+. Maritime customer feedback iste.

---

#### 5. **Risk Assessment Template Library (per task type)** — ÖNERİLEN

- **Kaynak:** ABS Wavesight NS Maintenance Manager — "predefined risk assessment templates."
- **Problem cümlesi:** Hot work, working aloft, enclosed space entry → bu işler öncesi risk assessment form doldurulmalı. Şu an Neryth checklist builder var ama "risk assessment" semantic kategori yok.
- **Fayda hipotezi:** Checklist Builder'a `category=RISK_ASSESSMENT` tag + sektör presetinde 5-10 hazır template (Maritime: hot work, enclosed space, aloft; Construction: confined space, fall protection; Energy: arc flash, LOTO). WO açılırken zorunlu tetik.
- **Effort:** S+ — 1 hafta. Checklist Builder'a category enum + preset seed + UI tagging. Permit/LOTO ile birleşik.
- **Risk:** Düşük — mevcut Checklist Builder uzantısı.
- **Neryth context:** Maritime, Construction, Energy, Manufacturing. 4 sektör.
- **Verdict:** Permit feature ile birleştirilebilir. Phase 4 içinde küçük commit.

---

#### 6. **Procurement Marketplace Integration (Procureship-style)** — REDDEDİLEN

- **Kaynak:** ABS Wavesight + Procureship partnership.
- **Problem cümlesi:** Şu an Neryth'in kapsamı dışı.
- **Fayda hipotezi:** Üçüncü taraf marketplace'e RFQ blast.
- **Effort:** L+ — ayrı bir partner ekosistem.
- **Risk:** Out of scope. Önce Vendor Quote Comparison (Enterprise #4) iç çekirdek yapılsın.
- **Verdict:** REJECT — out of scope.

---

#### 7. **Class-Specific PMS Compliance Report Export** — ÖNERİLEN

- **Kaynak:** DNV ShipManager Technical PMS — class society audit defense.
- **Problem cümlesi:** ABS/DNV/LR surveyor gemiye gelir, "show me PM compliance for last 12 months for these 30 critical equipments." Şu an Neryth bir tablo verir ama class-specific format yok.
- **Fayda hipotezi:** Maritime preset'te "Class Survey Report" PDF template — class society başlığı (ABS RuleSet 7.3.2 vs.), critical equipment ID listesi, her item için son PM tarihi + sonraki due + missed/done count + signed-by + photo proof. Tek-tık export.
- **Effort:** M — 1-1.5 hafta. PDF template + data aggregation + signature embed + class preset variants (ABS/DNV/LR/BV/NK/RINA).
- **Risk:** Class society format detayları değişir — versioned template.
- **Neryth context:** Maritime özel. Sales argümanı: "surveyor coming Monday? export Friday." Killer feature for Maritime.
- **Verdict:** Phase 9 (Reporting) içinde Maritime preset. ROI yüksek.

---

## Özet Tablosu

| # | Scout | Kandidat | Verdict | Effort | Sektör Etkisi |
|---|-------|----------|---------|--------|---------------|
| C1 | CMMS_CORE | Sub-Work-Orders | ÖNERİLEN | M | 4+ |
| C2 | CMMS_CORE | QR-Driven Public WR Portal | ÖNERİLEN | S+ | 11 |
| C3 | CMMS_CORE | AI Procedure Recommendation | ŞARTLI | M+ | 3-4 |
| C4 | CMMS_CORE | Background Data-Quality Agent | REJECT | L | — |
| C5 | CMMS_CORE | No-Code App Builder | REJECT | L+ | — |
| C6 | CMMS_CORE | Parts Availability at WO Create | ÖNERİLEN | S+ | 4+ |
| C7 | CMMS_CORE | Asset Hierarchy Navigation | ÖNERİLEN | M | 4 |
| C8 | CMMS_CORE | Voice-to-WO Mobile | REJECT | M | — |
| C9 | CMMS_CORE | Smart Tag Mapping (OT) | REJECT | — | — |
| E1 | ENTERPRISE | Risk-Based PM Prioritization | ÖNERİLEN | M | 11 |
| E2 | ENTERPRISE | Work Permit + LOTO | ÖNERİLEN | L | 5 |
| E3 | ENTERPRISE | MTBF/MTTR Asset Widget | ÖNERİLEN | M | 11 |
| E4 | ENTERPRISE | Vendor Quote Comparison | ŞARTLI | L | 3 |
| E5 | ENTERPRISE | Mobile Inspection Rounds | ÖNERİLEN | M | 5+ |
| E6 | ENTERPRISE | Sub-Org Global Reporting | REJECT | — | — |
| E7 | ENTERPRISE | Investment Decision (Repair vs Replace) | REJECT | L | — |
| M1 | MARITIME | Class Survey + Cert Lifecycle | ÖNERİLEN | M+ | 2 (Maritime, Aviation) |
| M2 | MARITIME | Drydock / Major Overhaul Project | ÖNERİLEN | L | 2 |
| M3 | MARITIME | Crew Certificate & Sea-Service | ŞARTLI (universal yap) | M | 5+ if universal |
| M4 | MARITIME | Voyage / Trip Tracking | ŞARTLI | M | 2 |
| M5 | MARITIME | Risk Assessment Template Library | ÖNERİLEN | S+ | 4 |
| M6 | MARITIME | Procurement Marketplace Integration | REJECT | — | — |
| M7 | MARITIME | Class-Specific PMS Compliance Export | ÖNERİLEN | M | 1 (Maritime) |

**Toplam 23 kandidat → 12 ÖNERİLEN, 4 ŞARTLI, 7 REDDEDİLEN.**

---

## Önerilen Sıralama (next-wave planning input)

Conductor'a sırasıyla şu kandidatları öncelikli sunuyorum (effort × ROI × tenant breadth):

1. **C2 (QR-Driven Public Request Portal)** — S+, 11 sektör, killer entry feature. Hemen önerilebilir.
2. **C6 (Parts Availability at WO Create)** — S+, mevcut BOM/inventory primitif'leri zaten var. Quick win.
3. **E1 (Risk-Based PM Prioritization)** — M, universal, AI-marketing değil ama gerçek-değer.
4. **E3 (MTBF/MTTR Asset Widget)** — M, universal, Phase 8 için ground-truth dataset besler.
5. **M5 (Risk Assessment Template Library)** — S+, Checklist Builder extension. 4 sektör.
6. **M7 (Class-Specific PMS Compliance Export)** — M, Maritime market-fit kritik.
7. **C1 (Sub-Work-Orders)** — M, foundation for M2 (Drydock). Plan as Phase 11.
8. **E5 (Mobile Inspection Rounds)** — M, 5+ sektör, mobile-first stratejinin extension'ı.

Diğer ÖNERİLEN ve ŞARTLI kandidatlar yukarıdakilerin foundation'ı oturduktan sonra değerlendirilir.

---

## Sources (web research)

- [MaintainX April 2026 — Sub-Work Orders, Part Availability, Nested PM, Session Timeout](https://help.getmaintainx.com/help-center-updates/april-2026)
- [MaintainX March 2026 changelog](https://www.getmaintainx.com/blog/whats-new-at-maintainx-march-2026)
- [UpKeep CMMS — Nova AI background agent](https://upkeep.com/)
- [UpKeep CMMS Review (Bulbthings, 2026)](https://bulbthings.com/blog/upkeep-review-2026-is-this-mobile-first-cmms-right-for-you)
- [IBM Maximo Application Suite — Predictive Maintenance](https://www.ibm.com/products/maximo/predictive-maintenance)
- [IBM Maximo Predict — RUL, failure probability, risk-based maintenance](https://www.naviam.io/products/ibm-maximo-application-suite/predict)
- [ABS Wavesight Nautical Systems — Maintenance Manager + permits](https://www.abswavesight.com/en/products/nautical-systems)
- [ABS Wavesight NS Mobile — 5 role-specific apps](https://www.marinelink.com/sponsored/pressrelease/abs-wavesight-nautical-systems-mobile-brings-fleet-management-to-102411)
- [DNV ShipManager Technical — PMS for class compliance](https://www.dnv.com/services/planned-maintenance-system-for-technical-ship-management-shipmanager-technical-1509/)
- [BASSnet — integrated maritime ERP (maintenance + crew + procurement)](https://www.bassnet.no/)
- [Veson IMOS Platform — voyage management context](https://veson.com/products/imos/)
- [Limble CMMS — QR public request portal](https://limble.com/products/cmms)
- [Limble vs Fiix asset hierarchy + QR scanning (2026)](https://www.fabrico.io/blog/best-cmms-software-with-qr-code-asset-tagging/)
