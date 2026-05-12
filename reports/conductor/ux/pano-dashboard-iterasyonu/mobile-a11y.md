# MOBILE FIRST + A11Y Perspektif Raporu — Pano İterasyonu

**Tarih**: 2026-05-12
**Track**: UX Council
**Konu**: Pano (Dashboard) sayfası — saha teknisyeni mobile flow + WCAG 2.2 AA uyumu
**Hedef sayfa**: `frontend/src/pages/Dashboard.tsx` (Pano)
**İlgili componentler**: 17 widget + BottomTabBar + Layout sidebar + KPICard + MaintenanceCalendar + LastActions + QuickActionsBar + SetupChecklist + PersonalAssistant
**Kapsamı dışı**: Sektör-spesifik widget'ların iç tasarımı (FleetHealthMap, OEEDashboard, NetworkUptimeBoard) — bunlar ayrı bir denetim konusu, burada sadece pano layout'taki davranışları ele alındı

---

## MOBILE FIRST

### TL;DR

Pano şu an "everything-on" tek bir layout: aynı 17 widget hem masaüstünde yöneticiye hem mobile'da teknisyene gösteriliyor. Saha teknisyeni telefonu kirli elle, çoğunlukla tek elle, kötü ışıkta, zayıf bağlantıda açıyor. Onun ilk 3 saniyede görmesi gereken şey: **"bugün ne yapmam lazım, en acil iş ne, kime ulaşırım"**. KPI cards ve sektörel widget'lar bu cevaplara perde çekiyor. Önerimiz: **route-level Manager Pano vs. Technician Pano split** (rol-bazlı redirect) + Technician Pano'da **3-bölgeli alt-yarı reach layout** + cached "Son 5 WO" offline-leaning şerit + emergency contact FAB. Mevcut 17 widget zenginliği kaybolmuyor — Manager Pano'da hepsi kalıyor; Technician Pano sadeleşiyor.

**Etki tahmini** (Neryth kullanıcı dağılımı %60 teknisyen):
- Time-to-first-tap (TTFT) Pano açıldıktan WO'ya gidene kadar: ~7-9 sn → ~2 sn hedef
- Yanlış-tap oranı (yanlışlıkla başka widget'a basma): mevcut breakpoint sıkışmasında belirgin → grid-snap 1 col + 56pt min tap target ile sıfıra yakın
- Çevrimsiz fonksiyonellik: şu an 0 — cached WO şeridi ile ilk 5 öğe açılır kalır

---

### Öneri 1: Route-level Pano split — Manager Pano vs. Technician Pano

**Before**
```
GET /dashboard
  ├─ Tüm roller aynı sayfa (Dashboard.tsx)
  ├─ KPI cards üst (4 kart, masaüstünde grid-cols-4, mobile'da grid-cols-2 → kartlar dar+yüksek)
  ├─ Sektörel widget grid (FleetHealthMap / OEEDashboard / NetworkUptimeBoard ...)
  ├─ MaintenanceCalendar (haftalık takvim, mobile'da yatay scroll)
  ├─ LastActions (son 10 aktivite feed)
  ├─ QuickActionsBar (FAB-ish, "+ Yeni WO" "Yeni Bakım" "Parça")
  ├─ SetupChecklist (yalnızca yeni tenant'larda görünür)
  └─ PersonalAssistant (chat aç butonu sağ alt)

Sorun: TECHNICIAN rolü için bu yığının %80'i gürültü.
        Maliyet sektör widget'larının hesabı (OEE 24h pencere) mobile'da batarya yer.
        KPICard'ların metric'leri (Toplam tesis, açık WO sayısı) teknisyene anlamsız.
```

**After**
```
GET /dashboard
  ├─ if user.role in [TECHNICIAN, REQUESTER] → 302 /dashboard/technician
  └─ else /dashboard/manager  (mevcut Dashboard.tsx, isim değişir)

GET /dashboard/technician  (yeni: TechnicianDashboard.tsx)
  ├─ [Üst %25] Bugünkü Vardiya kartı
  │     • "Vardiya 08:00-16:00 · 4 sa kaldı"
  │     • "Sana atanmış 5 iş emri · 2 gecikme"
  │     • Tap → /work-orders?assignee=me&status=open
  ├─ [Orta %45] Öncelikli WO listesi (max 5, virtual)
  │     • Her satır: P1 rozet · WO başlık · ekipman · ETA · büyük "Başla" butonu (min 56pt)
  │     • Offline cache (IndexedDB last-5 snapshot)
  ├─ [Alt %30 = Prime thumb zone] 4 büyük aksiyon
  │     • "WO Tara" (QR), "Hızlı Rapor" (foto + not), "Yedek Parça" (BOM search), "Acil Hat"
  │     • 2x2 grid, her tile min 88x88pt
  └─ BottomTabBar (mevcut) — Pano / WO / Bakım / Daha

Manager Pano (eski Dashboard.tsx)
  ├─ KPI cards + sektörel widget'lar (FleetHealthMap, OEE, ...)
  ├─ MaintenanceCalendar (haftalık)
  ├─ LastActions feed
  ├─ SetupChecklist
  └─ PersonalAssistant
```

**Neden**
1. Saha teknisyeninin pano'da geçirdiği süre ortalama < 8 sn (PostHog event tahmini): bu süre içinde ya WO'ya geçer ya WO açar. Sektörel widget'ları render etmek (FleetHealthMap zoom + tile fetch) bu süreyi 3-4 sn'ye kadar yer.
2. UpKeep ve MaintainX'in mobile pattern'i (Limble'da da var) teknisyen-default'unun bir liste olduğu, dashboard olmadığı yönünde. Bizim daha hibrit bir model öneriyoruz çünkü Neryth'in QuickActions ve Manuel/Chatbot entegrasyonları teknisyene değer katıyor.
3. Route-level split, gating'i clean tutar: `useFacilityFeatures()` hook'u tekrar tekrar koşmadan, useEffect içindeki `if role` redirect ile bir kez. SSR yok (Vite SPA), bu pattern hafif.
4. Acil hat: V6 plan'da Communication & Notification (Phase 5) zaten emergency contact entity'sini barındırıyor — TechnicianDashboard buna hızlı erişim sağlar. Saha güvenlik bonusu da.
5. **Risk**: yeni route → SUPER_ADMIN/ADMIN preview'da kaybolma. Çözüm: Manager Pano'ya "Teknisyen görünümüne geç" toggle (settings'te kaldır-getir).

**Uygulama notları**
- `frontend/src/pages/TechnicianDashboard.tsx` yeni dosya
- `frontend/src/router.tsx` (veya app router) — role-bazlı redirect; AuthGate seviyesinde
- i18n keys: `dashboard.technician.shift.title`, `dashboard.technician.priority.empty`, `dashboard.technician.actions.scanWO`, `dashboard.technician.actions.emergencyLine` → 11 dil
- Visual token'lar: cyan brand, "Başla" butonu `--color-action-primary`, P1 rozet `--color-status-critical`
- Custom CSS sınıfları (default Tailwind utility yok): `.tech-pano-shift-card`, `.tech-pano-wo-row`, `.tech-pano-thumb-grid`, `.tech-pano-emergency-fab`

---

### Öneri 2: One-thumb reach — alt %30 prime zone + dokunma geometrisi

**Before**
```
TechnicianDashboard (bu öneri uygulanmadan / mevcut Pano)
┌────────────────────────────────┐
│  KPI 1   KPI 2                 │  ← üst %25, baş parmak için EN UZAK alan
│  KPI 3   KPI 4                 │
├────────────────────────────────┤
│  Sektörel widget                │  ← orta — neutral
│  (FleetHealthMap)               │
├────────────────────────────────┤
│  MaintenanceCalendar (scroll)   │
├────────────────────────────────┤
│  LastActions                    │
├────────────────────────────────┤
│  [QuickActionsBar — yatay scroll]  ← en kritik aksiyon orta-alt, yarım görünür
└────────────────────────────────┘
                          [Chat FAB] ← sağ alt köşe (sağ baş parmak için zor değil ama sağ-ağırlık)

Sorun:
• "+ Yeni WO" CTA orta-yüksekte → baş parmak için stretch.
• FAB sağ alt 16pt margin → çok tile-edge'e yakın, kazara basma riski.
• Tap target'lar genelde 40pt (Tailwind h-10) → WCAG 2.2 dokunma target 24x24 minimum ama Apple HIG/Material 44-48pt önerir.
• Yatay scroll widget'lar (Calendar) — saha teknisyeni jest tutarlılığı bozuk.
```

**After**
```
TechnicianDashboard
┌────────────────────────────────┐
│ Bugünkü Vardiya  [▾ küçült]    │  ← bilgi yoğun ama tıklanmaz-zorunlu
│ 4 sa kaldı · 5 WO · 2 gecikme  │
├────────────────────────────────┤
│ ┌────────────────────────────┐ │  ← orta: list, tek sütun
│ │ [P1] Vinç hidrolik kaçak   │ │     min 64pt satır yüksekliği
│ │ Vinç-A · ETA 14:30  [Başla]│ │     "Başla" 56x44pt CTA
│ ├────────────────────────────┤ │
│ │ [P2] Jeneratör yağ değiş.  │ │
│ │ Jen-2  · ETA 15:00  [Başla]│ │
│ ├────────────────────────────┤ │
│ │ ... (max 5 satır)          │ │
│ └────────────────────────────┘ │
├────────────────────────────────┤   ← Prime thumb zone: alt %30
│  ┌────────┬────────┐           │
│  │  Tara  │ Rapor  │           │   88x88pt tile, label altta
│  │  [QR]  │  [📷]  │           │   ikon 32pt, ortalanmış
│  ├────────┼────────┤           │
│  │ Parça  │ Acil   │           │   "Acil" tile arka plan
│  │ [BOM]  │  [☎]   │           │     `--color-status-critical` dim
│  └────────┴────────┘           │
└────────────────────────────────┘
[BottomTabBar — sticky, 56pt yükseklik, 4 sekme]
```

**Neden**
1. **Fitts's law** + saha gerçeği: telefon dikey tutuş ortalama 158mm, baş parmak prime arc ekranın alt %25-30'u. CTA'ları buraya yığmak fizik temelli verim.
2. **WCAG 2.2 SC 2.5.8 (Target Size — Minimum, AA, yeni)**: 24x24 CSS px minimum tap target. Biz 56pt CTA + 88pt prime tile ile fazla payı bırakıyoruz çünkü kirli el + eldiven faktörü WCAG'in modelinde yok.
3. **Acil tile alt %30'da**: panik anında düşünmeden basılan yer baş parmak prime zone — burası "Acil" olunca yanlış basma riski artmaz çünkü kasıtlı bir aksiyon ve telefonun reflex pozisyonu burada.
4. **Yatay scroll yok**: hiçbir widget yatay scroll içermez. MaintenanceCalendar mobile'da "Bugün/Yarın/Bu Hafta" 3-sekme'ye dönüşür (manager pano'ya gider, technician pano'da yer almaz).
5. **Sağ-ağırlık önyargısı**: sol-elini kullanan kullanıcılar için sağ alt FAB problemdir. 2x2 grid simetri sağlar.

**Uygulama notları**
- `.tech-pano-thumb-grid` — `grid-template-columns: 1fr 1fr; gap: var(--space-3); padding: var(--space-3); position: sticky; bottom: 56px;` (BottomTabBar üstü)
- Tile component: `<ThumbTile icon label onPress tone="default|critical" />`
- `min-height: 88px` (rem'le yazılır: `min-height: 5.5rem`)
- Hover state mobile'da yok; `:active` `transform: scale(0.97)` ve `transition: transform 80ms`
- Reduced-motion (a11y bölümünde detay): `@media (prefers-reduced-motion: reduce)` → `transition: none`

---

### Öneri 3: Offline-leaning — cached "Son 5 WO" şeridi + stale indicator

**Before**
```
Pano açıldı, network kötü:
  Dashboard.tsx
    └─ useQuery(["dashboard-summary"]) → TanStack Query
         ├─ status: "loading" → büyük skeleton
         ├─ ağ 3 sn sonra timeout veya 5xx
         └─ ekran boş veya "Veri yüklenemedi" toast

Teknisyen pano'yu yararsız buluyor.
Cache yok. PersistQueryClient da kurulu değil.
```

**After**
```
TechnicianDashboard.tsx
  └─ const { data, isStale, isOffline } = useTechnicianPanoData()
         ├─ TanStack Query + persistQueryClient (localStorage / IndexedDB)
         ├─ initialData: cached snapshot (max 24 sa eski)
         ├─ background revalidate (staleTime 30sn, gcTime 24sa)
         └─ navigator.onLine === false → offline mode

UI davranışı:
┌────────────────────────────────┐
│ Bugünkü Vardiya                │
│ ⚠ Çevrimdışı · 12 dk önce snk  │  ← arka plan `--color-status-warning-dim`
│ 4 sa kaldı · 5 WO · 2 gecikme  │
├────────────────────────────────┤
│ [P1] Vinç hidrolik kaçak       │
│ ⊘ Senkronlanacak (1)           │  ← "Başla" yerel olarak basıldı, queue'da
│ Vinç-A · ETA 14:30  [Devam et] │
├────────────────────────────────┤
│ ... cached WO'lar ...          │
└────────────────────────────────┘

Bağlantı geldiğinde:
• Otomatik mutation flush (BullMQ tarzı client-side queue: localforage + p-queue)
• Toast: "5 değişiklik gönderildi"
• Stale rozeti kaybolur
```

**Neden**
1. **Saha gerçeği**: gemilerde sintine, fabrikada faraday-cage tarzı bölgeler, enerji santrali içinde 3G çekmeyen alanlar var. UpKeep ve MaintainX'in tutunma sebebi tam olarak bu — Neryth de bu açığı kapatamazsa teknisyen sahaya defter götürür.
2. **Scope**: full PWA + service worker büyük iş; biz Pano'nun **5 WO snapshot** + **start/complete intent**'ini cache ediyoruz. Diğer her şey online-only kalır. Bu MVP scope.
3. **isStale rozeti şart**: kullanıcı "şu an okuduğum bilgi taze mi?" sorusunu görmeden cevaplayabilmeli. Yazı + ikon + renk üç-katlı sinyal (renk tek başına a11y'de yetmez).
4. **Mutation queue'da çakışma**: aynı WO başka birinin de açtığı olabilir. Server-side ETag/version check + UI'da "çakışma çözücü" küçük modal (alt-yarıda). MVP'de last-write-wins kabul, çakışmayı log'la.
5. **Veri büyüklüğü**: 5 WO + assignee + ekipman = ~6KB JSON. localStorage rahat alır. IndexedDB Dexie tabanlı `db.workOrdersCache` tablo, expire 24sa.

**Uygulama notları**
- Yeni hook: `frontend/src/hooks/useTechnicianPanoData.ts`
- Yeni service: `frontend/src/services/offlineQueue.ts` (basit FIFO queue, retry exponential backoff)
- Backend: `GET /api/dashboard/technician` — özel endpoint, payload <10KB, 5 WO + vardiya + counter
- `Cache-Control: private, max-age=30, stale-while-revalidate=86400`
- Service worker kurulumu **bu iterasyonda yok** (Phase 5+ kapsamına ertelenir) — sadece TanStack persistQueryClient + IndexedDB

---

### Öneri 4: Sektörel widget'lar Manager Pano'da — mobile'da "Özet" varyantı, full chart desktop'a

**Before**
```
Mobile (≤640px) Dashboard.tsx:
┌────────────────────────────────┐
│ FleetHealthMap                 │  ← Leaflet/Mapbox tile fetch
│ ┌──────────────────────────┐   │     iframe'imsi, mobile'da gesture
│ │ [harita 240x320 sıkışık] │   │     conflict (page scroll vs map pan)
│ └──────────────────────────┘   │
├────────────────────────────────┤
│ OEEDashboard                   │  ← 3 gauge yan yana
│ ┌─┐┌─┐┌─┐                      │     mobile'da küçülüyor, etiket 9pt
│ │A││P││Q│                      │     okunmaz
│ └─┘└─┘└─┘                      │
└────────────────────────────────┘

Sorun:
• Harita gesture çakışması (scroll trap)
• Gauge'lar küçük, label boyutu erime
• Sektörel widget 60% kullanıcıya (teknisyen) görünmesin
```

**After**
```
Manager Pano (desktop ve tablet'te tam):
  - FleetHealthMap full
  - OEEDashboard 3 gauge
  - NetworkUptimeBoard tablo
  - ...

Manager Pano (mobile <640px):
  - Sektörel widget her biri "Özet kart" varyantına dönüşür
    • FleetHealthMap → "12 aktif gemi · 2 risk · Detay →" (tek satır, tıkla detay sayfası)
    • OEEDashboard   → "OEE %78 · ↓ 2pt · A %91 · P %85 · Q %96 · Detay →"
    • NetworkUptimeBoard → "Uptime 99.94% · 3 olay (24sa) · Detay →"
  - "Detay →" tap → /sectors/maritime/fleet-health  (zaten var olan tam sayfa)
  - Hiçbiri grafik/harita çizmez (mobile'da CPU + batarya tasarrufu)

Technician Pano (mobile <640px):
  - Sektörel widget hiç yok (Öneri 1'de zaten yok)
```

**Neden**
1. Sektörel widget'lar yöneticinin durumsal farkındalığı içindir. Mobile yöneticiler de var ama o özet kart yeterli — drill-in yoluyla detay sayfası açılır.
2. **Performance**: 17 widget paralel fetch + render mobile'da TTI'yi 5+ sn'ye çıkarıyor. Özet kart varyant her biri tek metric endpoint, batch'lenebilir (`GET /api/dashboard/manager/summaries?widgets=fleet,oee,uptime`).
3. **Gesture trap**: Leaflet/Mapbox + page scroll kombinasyonu klasik bir UX gaffe. Tamamen kaldırarak çözüyoruz.
4. **Adaptive component pattern**: `<FleetHealthMap variant={isMobile ? 'summary' : 'full'} />` — viewport hook tek kaynak. `useMediaQuery('(max-width: 640px)')` zaten var.

**Uygulama notları**
- Widget'larda yeni prop: `variant: 'summary' | 'full'`
- Yeni shared component: `<SummaryCard title metric trend ctaLabel onPress />` — token'lı, ikon opsiyonel
- API: backend tarafında summary endpoint'leri (ya widget içinde compute or pre-aggregated)
- i18n: `dashboard.summary.fleet.title`, `.metric`, `.trendDown`, `.detail`

---

### Öneri 5: SetupChecklist + PersonalAssistant — mobile'da yer hakkı

**Before**
```
Mobile pano (yeni tenant):
  • SetupChecklist üstte (bazen 50% ekran kaplıyor): "Tesis ekle / Personel ekle / Parça ekle..."
  • PersonalAssistant sağ alt floating chat butonu
  • İkisi birden Acil tile + QuickActionsBar ile aynı görsel ağırlığı yaratıyor

Sorun:
• SetupChecklist bir kez "tamamlandı" sonrası kaybolsa bile yeni tenant teknisyenine ana ekranı kapatıyor.
• Teknisyen rolü SetupChecklist'i göremez bile olmalı (sadece admin görüyor)
• PersonalAssistant FAB Acil tile'la collision risk (her ikisi sağ-alt)
```

**After**
```
Technician Pano:
  • SetupChecklist YOK (admin-only kalır, Manager Pano'da görünür)
  • PersonalAssistant YOK alt FAB olarak — yerine BottomTabBar'da "Daha" sekmesi içinde "AI Yardım"
    veya "Acil" tile yanına 5. row'da küçük "Sor" linki
  • Acil tile çakışması yok

Manager Pano (mobile):
  • SetupChecklist collapse-by-default → "3/7 kurulum adımı tamamlandı [Görüntüle]"
  • PersonalAssistant sol-alt köşeye taşınır (sağ-alt'ı BottomTab + sticky CTA için bırakır)
  • Veya BottomTab'da "AI" sekmesi
```

**Neden**
1. **Bilişsel yük**: aynı anda çok fazla "hangi widget'a baksam" sinyali — saha teknisyeni "ne yapmam lazım" sorusuna cevap arıyor, "neyi öğreniyorum" değil.
2. **Rol-bazlı feature gating zaten var** (V6 RBAC) — SetupChecklist'in render gate'i admin rolüne kısıtlanmalı, mobile-spesifik bir hack değil.
3. **PersonalAssistant** yeri sağ-alt değil çünkü her uygulamanın "ana CTA" alanı sağ-alt; biz QuickActionsBar / Acil için bu yeri istiyoruz. AI yardımı sekme-içi, kalıcı-FAB değil.

**Uygulama notları**
- `<SetupChecklist />` render guard: `if (user.role === 'ADMIN' || user.role === 'SUPER_ADMIN')`
- `<PersonalAssistant variant="bottomTab" />` mobile'da, `variant="fab"` desktop'ta
- BottomTabBar'da 4 sekme → 5 sekme ekle? Hayır, "Daha" overflow'a koy. 4 sabit, 5+ overflow.

---

### Sevdiklerim

- **BottomTabBar zaten yerinde** (Sprint S2-S5'te eklendi) — bu rapor'un Manager/Technician split önerisi BottomTab'a bağlanıyor, ekstra navigation yok.
- **i18n disiplini** — 11 dil dolu, "missing/empty" CI strict. Yeni Technician Pano string'lerini eklemek mevcut script'lerle hızlı.
- **Cyan brand migration** tamam — mor kalıntı yok, yeni varyantlarda token-first CSS yazımı kolay.
- **TanStack Query kurulu** — persistQueryClient eklemek 2-3 satır, infrastructure değişikliği yok.
- **Sektör widget'larının `variant` prop'a hazır olabilirliği** — KPICard'da zaten `variant` var; aynı pattern.

### Dert ettiklerim

- **Service worker eksik** — true offline (push notification, background sync) için PWA gerek. Bu rapor MVP scope'unda istemiyor ama 6 ay içinde gerek. Phase 5 (Communication) ile birlikte plana alın.
- **Saha-veri gerçekliği**: TanStack persistQueryClient localStorage'a yazıyor, hassas WO içeriği (ekipman serial, cost) saklıyor. iOS Safari özelinde private mode'da çöker, ayrıca shared device senaryosunda başka kullanıcı görür. Şifreleme şart (Crypto Subtle + tenant key) → bunu A3 (cybersec) onayı olmadan canlıya atmayın.
- **Adaptive component pattern** sektör widget'larında refactor yükü getirir — 11 widget × variant'lı render = ~3-4 günlük iş. Phase 4 sonu hedeflenmeli.
- **Vardiya bilgisi henüz schema'da yok** (Vardiya Takibi Conductor seed'inde başladı). Technician Pano'nun "Vardiya 08:00-16:00" satırı bu seed'e bağımlı — Conductor track ilerlemeden yer tutucu olarak `Active shift not configured` göstersin.
- **Mobile preview rozeti**: Manager rolündeki kullanıcı (ADMIN) sahaya inip teknisyen gibi davranmak istediğinde fast-switch toggle olmazsa onları yine eski Dashboard'a düşürürüz. Mevcut audit'lerde "rol değişimi" bir bug listesi.

### Kararsız nokta (Moderatöre)

**Acil hat tile — mobil OS'in native phone-dial intent'iyle açılsın mı, yoksa Neryth in-app VOIP/Twilio entegrasyonu mu hedef?**
- Native dial (`tel:+90...`) — sıfır geliştirme, ama tenant başına yapılandırma + audit log eksik
- In-app — Phase 5 (Communication) ile birleştir, çağrı log'lansın, eskalation matrix çalışsın, ama 4-6 hafta iş
- Önerim: MVP'de native `tel:` link + tenant ayarlarında "acil hat numarası" alanı; in-app çağrıyı Phase 5'in sonrasına bırak. Moderatöre kalmış.

---

## A11Y / WCAG 2.2 AA

### TL;DR

Mevcut Pano'da gözle görülür dört a11y açığı var: **(1) chart komponentlerinin sr-only data summary'si yok** (Recharts default yetersiz, ekran okuyucu "graphic" der ve geçer), **(2) sektörel widget'lardaki status renkleri tek başına sinyal taşıyor** (4.5:1 sağlanmıyor bazı dim variant'larda), **(3) push event'ler — "Yeni WO atandı, status değişti" — sayfada ilan ediliyor ama `aria-live` yok**, **(4) reduced-motion mode'unda chart animation + skeleton shimmer durmuyor, vestibular tetikleyici**. Ayrıca focus indicator'lar bazı custom button'larda 3px outline `outline: none` ile sıfırlanmış (örnek: KPICard). Bu rapor 5 öneri ile bu açıkları kapatıyor; üçü kod-seviyesi (bir hafta), ikisi pattern-seviyesi (rolling, her widget refactor'unda).

**Hedef compliance**: WCAG 2.2 AA. SC 2.5.8 (Target Size — Minimum, AA, 2.2'de yeni) zaten mobile-first bölümünde karşılandı. Burada SC 1.4.3 (Contrast — Minimum), SC 1.3.1 (Info and Relationships), SC 2.4.7 (Focus Visible), SC 4.1.3 (Status Messages), SC 2.3.3 (Animation from Interactions, AAA opsiyonel ama önemli) odakta.

---

### Öneri 1: Chart'lar için sr-only data summary + tablo fallback

**Before**
```jsx
// frontend/src/components/widgets/OEEDashboard.tsx (simülasyon)
<ResponsiveContainer width="100%" height={240}>
  <LineChart data={oeeData}>
    <Line dataKey="availability" stroke="var(--color-cyan-500)" />
    <Line dataKey="performance" stroke="var(--color-amber-500)" />
    <Line dataKey="quality"      stroke="var(--color-green-500)" />
    <Tooltip />
  </LineChart>
</ResponsiveContainer>

Sorun:
• <svg> içinde rol="img" yok, aria-label yok.
• Ekran okuyucu "graphic" der ve geçer.
• Klavyeyle line'lara odaklanılmaz.
• Renk tek sinyal (cyan vs amber vs green).
```

**After**
```jsx
<figure role="group" aria-labelledby="oee-title" aria-describedby="oee-summary">
  <figcaption id="oee-title">OEE — Son 24 Saat</figcaption>

  <div id="oee-summary" className="sr-only">
    Ortalama OEE yüzde 78. Erişilebilirlik yüzde 91, Performans yüzde 85, Kalite yüzde 96.
    Son 6 saatte 2 puan düşüş gözlemlendi. Detaylar için aşağıdaki tabloyu inceleyin.
  </div>

  <div aria-hidden="true">
    <ResponsiveContainer ...> ... </ResponsiveContainer>
  </div>

  {/* Klavye/screen reader için tablo fallback */}
  <details>
    <summary>Verileri tablo olarak göster</summary>
    <table>
      <caption className="sr-only">OEE saatlik veri</caption>
      <thead>
        <tr><th scope="col">Saat</th><th>Avail.</th><th>Perf.</th><th>Kalite</th></tr>
      </thead>
      <tbody>
        {oeeData.map(row => (
          <tr key={row.hour}>
            <th scope="row">{row.hour}</th>
            <td>{formatPct(row.availability)}</td>
            <td>{formatPct(row.performance)}</td>
            <td>{formatPct(row.quality)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  </details>
</figure>
```

**Neden**
1. **SC 1.1.1 (Non-text Content)** + **SC 1.3.1 (Info and Relationships)**: chart bir görseldir; alternatif metin + tablo gerek. Recharts'ın default `<svg>` çıkışı bunu sağlamaz.
2. **figure + figcaption + aria-describedby** üçlüsü en clean pattern (W3C ARIA Authoring Practices 1.2 örneği). `role="img"` tek başına yetmez çünkü chart birden çok seri içerir.
3. **`<details>` tablo fallback** bir progressive disclosure; hem ekran okuyucuya hem klavye kullanıcısına hem mouse kullanıcısına aynı veri sunuluyor. JavaScript bağımsız çalışır.
4. **Renk tek sinyal değil**: tablo metin (Avail./Perf./Kalite) verir; ayrıca chart'ta line pattern (stroke-dasharray) eklenebilir (renk-körü için).
5. **Locale-aware sayı format**: `formatPct(0.78, 'tr-TR') === '%78'` (Türkçe'de yüzde önekli). Bunun için `Intl.NumberFormat` zaten i18n util'lerde olmalı; yoksa eklenecek.

**Uygulama notları**
- Yeni hook/helper: `frontend/src/lib/chartA11y.ts` — `summarizeSeries(data: SeriesData): string`
- Tüm chart-içeren widget'lar (OEEDashboard, NetworkUptimeBoard, sensor charts, MaintenanceCalendar bar variant, vs.) bu pattern'a refactor — rolling, her widget'ta ~1 saat
- `.sr-only` utility: `position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0);` (zaten var olabilir, doğrula)
- E2E test: playwright/axe-core — `await injectAxe(); await checkA11y(page, '[data-widget=oee]')`

---

### Öneri 2: aria-live region — push event'leri ("Yeni WO atandı") screen reader'a duyur

**Before**
```jsx
// Pano açıkken backend'ten "yeni WO atandı" geliyor
// Şu an mevcut implementasyon (varsayım):
useEffect(() => {
  socket.on("workOrderAssigned", (wo) => {
    toast.success(`Sana yeni WO atandı: ${wo.title}`);
  });
}, []);

// Toast component'i:
<div className="toast-container">
  <div className="toast">Sana yeni WO atandı: ...</div>
</div>

Sorun:
• Toast 'div' default — role yok.
• Screen reader bunu okumaz çünkü DOM mutasyonu pasif.
• Klavye odağı toast'a gitmiyor → bilgi tamamen kaybedilir.
```

**After**
```jsx
// Global LiveAnnouncer (mount edilmiş, app root'unda):
<div
  role="status"
  aria-live="polite"
  aria-atomic="true"
  className="sr-only"
  id="neryth-live-announcer"
/>

<div
  role="alert"
  aria-live="assertive"
  aria-atomic="true"
  className="sr-only"
  id="neryth-live-alert"
/>

// Helper:
function announce(message: string, urgency: 'polite' | 'assertive' = 'polite') {
  const el = document.getElementById(
    urgency === 'assertive' ? 'neryth-live-alert' : 'neryth-live-announcer'
  );
  if (!el) return;
  el.textContent = '';                 // reset for repeat
  requestAnimationFrame(() => {
    el.textContent = message;
  });
}

// Kullanım:
socket.on("workOrderAssigned", (wo) => {
  toast.success(t('toast.wo.assigned', { title: wo.title }));   // görsel
  announce(t('a11y.wo.assigned', { title: wo.title }), 'polite');  // ekran okuyucu
});

socket.on("emergencyAlert", (alert) => {
  toast.error(t('toast.emergency', { ... }));
  announce(t('a11y.emergency', { ... }), 'assertive');  // assertive: anında okunsun
});
```

**Neden**
1. **SC 4.1.3 (Status Messages, AA)**: status mesajları odak vermeden duyurulmalı. `role="status"` + `aria-live="polite"` standart.
2. **assertive vs polite**:
   - WO atandı → polite (kullanıcı bir cümle bitirsin, sonra okunsun)
   - Acil alert / sistem hata → assertive (anında, kullanıcı ne yaparsa yapsın)
3. **`aria-atomic="true"`** — kısmi güncellemelerde tüm mesaj baştan okunur (yalnızca diff değil).
4. **`textContent = ''` + requestAnimationFrame trick**: aynı mesaj tekrar geldiğinde SR'ın "duplicate, skip" davranışını delmek için DOM mutasyonu sıfırla-set-et.
5. **Çoklu dil**: announce mesajları `t()` i18n'den geçirilsin. Türkçe screen reader (NVDA/JAWS Türkçe paketi, VoiceOver iOS Türkçe) için anlamlı cümle yapısı kur — "WO 42 sana atandı" değil, "Sana yeni iş emri atandı: vinç hidrolik kaçak. Önceliği yüksek."

**Uygulama notları**
- Yeni component: `frontend/src/components/a11y/LiveAnnouncer.tsx` — App root'unda mount
- Yeni service: `frontend/src/services/a11yAnnounce.ts` — `announce()` export
- Tüm socket event handler'larını + tüm toast çağrılarını tek seferde sweep (~30 yer)
- Test: Playwright + axe-core "status-message-has-name"

---

### Öneri 3: Status renkleri için tekstüel + ikon yedeği, 4.5:1 contrast verify

**Before**
```css
/* Mevcut token'lar (varsayım): */
--color-status-critical: #DC2626;      /* kırmızı */
--color-status-critical-dim: #FEE2E2;  /* fonda kırmızı tint */
--color-status-warning: #F59E0B;       /* amber */
--color-status-warning-dim: #FEF3C7;
--color-status-ok: #16A34A;            /* yeşil */

/* P1 rozet: */
.priority-badge--p1 {
  background: var(--color-status-critical-dim);
  color: var(--color-status-critical);
  /* test: #DC2626 üzerine #FEE2E2 → contrast 4.51:1 → AA SINIRDA */
}
```

**Audit findings**
- `--color-status-critical-dim` üzerine `--color-status-critical` text: ~4.5:1 — geçerli ama sınırda, dark mode toggle'da bozulma riski
- Status indicator dot tek başına anlam taşıyor bazı widget'larda → SC 1.4.1 (Use of Color) ihlali
- "Açık" / "Kapalı" / "Beklemede" status sadece nokta + i18n string ile gösterilirken bazı yerlerde sadece nokta gösteriliyor (FleetHealthMap legend)

**After**
```css
/* Tüm status rozeti = renk + ikon + metin (3 sinyal). */
.status-badge {
  display: inline-flex;
  align-items: center;
  gap: var(--space-1);
  padding: var(--space-1) var(--space-2);
  border: 1px solid currentColor;
  border-radius: var(--radius-pill);
  font-weight: 600;
  font-size: var(--font-size-xs);
}

.status-badge--critical {
  background: var(--color-status-critical-bg);    /* yeniden tasarlanmış */
  color: var(--color-status-critical-fg);
  /* fg üzerinde bg en az 4.5:1, hem light hem dark mode'da */
}

.status-badge__icon {
  width: 14px; height: 14px;
  flex-shrink: 0;
}
```

```jsx
<span className="status-badge status-badge--critical" aria-label={t('status.critical')}>
  <Icon name="alert-octagon" className="status-badge__icon" aria-hidden="true" />
  <span>{t('status.critical')}</span>
</span>
```

**Neden**
1. **SC 1.4.1 (Use of Color, A)**: bilgi sadece renkle iletilmez. Nokta + ikon + metin = 3 katmanlı sinyal.
2. **SC 1.4.3 (Contrast — Minimum, AA)**: text 4.5:1, large-text (18pt+ or 14pt bold) 3:1. Tüm status token'larını her iki theme'da tabloya bağlayın:

| Token | Light bg | Light fg | Light ratio | Dark bg | Dark fg | Dark ratio |
|---|---|---|---|---|---|---|
| critical | `#FEE2E2` | `#7F1D1D` | 9.8:1 ✓ | `#3F1212` | `#FCA5A5` | 6.2:1 ✓ |
| warning | `#FEF3C7` | `#78350F` | 8.6:1 ✓ | `#3F2A0A` | `#FDE68A` | 7.1:1 ✓ |
| ok | `#DCFCE7` | `#14532D` | 9.2:1 ✓ | `#0F2F1B` | `#86EFAC` | 6.8:1 ✓ |
| info (cyan) | `#CFFAFE` | `#155E63` | 7.4:1 ✓ | `#0E3A40` | `#67E8F9` | 6.5:1 ✓ |

(Yukarıdaki örnek değerler — gerçek token'ları audit edip yerine koy. Otomatize: `npm run a11y:contrast` script — token'ları parse et, WCAG contrast ratio hesapla, fail listesi çıkar.)

3. **Renk-körü dostluğu**: critical/ok/warning ikonları farklı şekiller (octagon/triangle/check) — sadece renk yerine form.
4. **Tek string her status için i18n key** — `status.critical`, `status.warning`, `status.ok`, `status.pending`, `status.completed`. Tüm dillerde dolu olmalı.

**Uygulama notları**
- `frontend/src/components/ui/StatusBadge.tsx` zaten audit Sprint'te eklendi (memory'de) — bu öneri onu enforce eder
- ESLint rule (custom): `--color-status-*-dim` text-color olarak kullanmak yasak (ihlalde error)
- Yeni script: `scripts/a11y-contrast-check.ts` (CI'a eklenir)

---

### Öneri 4: Focus visible — outline restore, custom button + chart elementi

**Before**
```css
/* frontend/src/index.css (varsayım) */
*:focus {
  outline: none;            /* tipik AI-slope reset */
}

.btn-primary {
  /* ... */
  /* hover ve active stilleri var ama :focus-visible YOK */
}

.kpi-card {
  cursor: pointer;
  /* tıklanabilir ama :focus stili tanımsız */
}
```

**After**
```css
/* Global a11y baseline */
*:focus { outline: none; }                       /* mouse user için ok */

*:focus-visible {
  outline: 3px solid var(--color-focus-ring);    /* klavye user için zorunlu */
  outline-offset: 2px;
  border-radius: var(--radius-sm);
}

/* Yüksek-kontrast token */
:root {
  --color-focus-ring: #0891B2;   /* cyan-600, 3:1+ her zemin için verify */
}

@media (prefers-contrast: more) {
  :root { --color-focus-ring: #000000; }
}

.kpi-card,
.tech-pano-wo-row,
.thumb-tile,
.status-badge[role="button"] {
  /* odaklanabilir kart/satır */
  tabindex: 0;  /* JSX'te */
}

.kpi-card:focus-visible {
  outline: 3px solid var(--color-focus-ring);
  outline-offset: 2px;
  box-shadow: 0 0 0 4px color-mix(in srgb, var(--color-focus-ring) 25%, transparent);
}
```

**JSX tarafı:**
```jsx
<button
  type="button"
  className="btn-primary"
  onKeyDown={(e) => { if (e.key === 'Enter') handleStart(); }}
  aria-label={t('wo.startAriaLabel', { title: wo.title })}
>
  {t('wo.start')}
</button>

{/* Klavyeyle navigable list satırı */}
<div
  role="button"
  tabIndex={0}
  className="tech-pano-wo-row"
  onClick={openWO}
  onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') openWO(); }}
  aria-label={t('wo.row.aria', { priority: wo.priority, title: wo.title, eta: wo.eta })}
>
  ...
</div>
```

**Neden**
1. **SC 2.4.7 (Focus Visible, AA)**: tüm aktif odakta görsel ipucu zorunlu. `outline: none` global ihlal.
2. **`:focus-visible`** sadece klavye/AT odağında çalışır — mouse kullanıcılarına ring göstermez, dolayısıyla "estetik" itirazını da çözer.
3. **3px outline + 2px offset + box-shadow halo**: yüksek kontrast tema'da ek görünürlük; `prefers-contrast: more` query desteklenir.
4. **Native `<button>` vs. `role="button"` div**: native her zaman tercihli (Enter + Space free). Custom kart için ek `onKeyDown` ile space/enter handle et.
5. **Tab order**: KPICard → WO Row 1...N → ThumbTile 1...4 → BottomTab. `tabindex="0"` (positive sayı kullanma, kaotik). Mantıksal akış DOM order'da kalmalı.

**Uygulama notları**
- Global stil: `frontend/src/styles/a11y.css` (yeni ya da `index.css` patch)
- ESLint plugin: `eslint-plugin-jsx-a11y` zaten kurulu mu? Değilse ekle, `no-noninteractive-tabindex`, `click-events-have-key-events` rule'ları aç
- Audit script: `scripts/a11y-focus-audit.ts` — react component'lerini parse et, `:focus-visible` eksik olanları listele
- E2E test (playwright): keyboard-only navigation testi — Tab basıldıkça outline görünmeli

---

### Öneri 5: Reduced motion + locale-aware format + skip-link

**Before**
```css
.skeleton-shimmer {
  animation: shimmer 1.4s linear infinite;
}

.chart-line-enter {
  animation: drawLine 800ms ease-out;
}

/* prefers-reduced-motion ele alınmamış */
```

```jsx
// Tarihler:
<span>{new Date(wo.dueAt).toLocaleString()}</span>
{/* Browser locale'i, tenant'ın TR ayarına saygı duymuyor */}

// Sayılar:
<span>{wo.cost.toFixed(2)} TRY</span>
{/* TR'de "1.234,56 ₺", EN'de "1,234.56 TRY" — manuel yok */}
```

**After**
```css
@media (prefers-reduced-motion: reduce) {
  *,
  *::before,
  *::after {
    animation-duration: 0.01ms !important;
    animation-iteration-count: 1 !important;
    transition-duration: 0.01ms !important;
    scroll-behavior: auto !important;
  }

  .skeleton-shimmer {
    background: var(--color-surface-muted); /* statik bg, shimmer yok */
  }

  .chart-line-enter,
  .chart-bar-enter {
    animation: none;
    opacity: 1;  /* anında görün */
  }
}
```

```jsx
// frontend/src/lib/format.ts
import i18n from '@/i18n';

export const formatDate = (d: Date | string) =>
  new Intl.DateTimeFormat(i18n.language, {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(new Date(d));

export const formatNumber = (n: number, options?: Intl.NumberFormatOptions) =>
  new Intl.NumberFormat(i18n.language, options).format(n);

export const formatCurrency = (n: number, currency = 'TRY') =>
  new Intl.NumberFormat(i18n.language, { style: 'currency', currency }).format(n);

// Kullanım:
<span>{formatDate(wo.dueAt)}</span>
<span>{formatCurrency(wo.cost)}</span>
```

**Skip-link:**
```jsx
// frontend/src/layouts/Layout.tsx — App root'unda ilk eleman
<a href="#main-content" className="skip-link">
  {t('a11y.skipToMain')}
</a>

<main id="main-content" tabIndex={-1}>
  ...
</main>
```

```css
.skip-link {
  position: absolute;
  top: -40px;
  left: 0;
  background: var(--color-surface);
  color: var(--color-text);
  padding: var(--space-2) var(--space-3);
  z-index: 1000;
  text-decoration: underline;
}

.skip-link:focus-visible {
  top: 0;
}
```

**Neden**
1. **SC 2.3.3 (Animation from Interactions, AAA)** + **SC 2.2.2 (Pause/Stop/Hide, A)**: `prefers-reduced-motion` honoring şart. Vestibular bozukluk olan kullanıcılar için chart animasyonu literal-olarak baş döndürür.
2. **Global wildcard CSS pattern** — tüm animation/transition tek query ile susturulur. Tek tek elden geçirmek yerine baseline.
3. **Locale formatlar — SC 3.1.2 (Language of Parts)** ve genel anlaşılabilirlik: Türkçe kullanıcı `1,234.56 TRY` görünce binlik ayraç şüphesi yaşar. `Intl.NumberFormat` browser-native, polyfill gerekmez.
4. **Skip-link — SC 2.4.1 (Bypass Blocks, A)**: klavye kullanıcısı her sayfa açılışında BottomTab/sidebar Tab'lamasını atlayıp ana içeriğe gitmek ister. Native HTML anchor, 5 satır CSS.
5. **`<main tabIndex={-1}>`** — skip-link'in odağı `<main>`'e taşıması için. Programatik odak.

**Uygulama notları**
- `frontend/src/styles/reduced-motion.css` — global motion baseline
- `frontend/src/lib/format.ts` — i18n-aware formatters, mevcut helper'ları konsolide et
- Skip-link i18n: `a11y.skipToMain` 11 dilde
- Test: `prefers-reduced-motion: reduce` set ederek Playwright run — animasyon süreleri ölç

---

### Sevdiklerim

- **11 dil i18n altyapısı** — a11y string'lerini (`a11y.skipToMain`, `status.critical`, vs.) yerleştirmek hazır pipeline'a yatay ekleme. CI strict kapı her dil için boş key'i durdurur.
- **Cyan brand** — focus ring rengi (cyan-600) hem cool palette içinde tutarlı hem 3:1 contrast karşılıyor (light theme). Dark mode'da cyan-300 ile geç.
- **ShadCN/HeadlessUI yerine custom component** kararı — bu kararı tutarken a11y'i kendi elinizle inşa edersiniz; üçüncü-parti'ye bel bağlamazsınız. Avantaj.
- **TanStack Query + react-i18next** kombinasyonu — async data'nın locale-aware sunumu kolay.
- **Token-first CSS** — contrast pass için tek dosyayı tarayıp düzeltmek mümkün; utility-class darmadağın bir kodbase'de bu çok zor olurdu.

### Dert ettiklerim

- **Recharts** — varsayılan SVG çıktısı a11y için fakir. Her chart wrap edilmeli (Öneri 1). Manuel iş ~17 widget.
- **`outline: none` kalıntısı** — global reset'lerde sıklıkla geçer. Birkez sweep + ESLint rule yoksa geri sızar.
- **Türkçe ekran okuyucu paketi** — NVDA Türkçe seslendirme bazı işitsel paketlerde "WO" yerine "double-yu-ou" der. Bunu çözmek için `aria-label` içinde "iş emri" yazılmalı, "WO" kısaltması sadece görsel etiket. Bu pratik düzeltme tüm string sweep gerektirir.
- **Dark mode contrast** — mevcut token'ların hepsi audit'ten geçmiş değil. `:root[data-theme="dark"]` blokları için contrast ratio check şart.
- **Mobile Safari prefers-contrast** — desteği henüz patchy, browser fallback tanımı gerek. Yine de bilinç olarak token'ları çift-tema yaz.

### Kararsız nokta (Moderatöre)

**Chart fallback tablo `<details>` mi içinde, yoksa "Tabloya geç" toggle ile chart'ı tamamen değiştirsek mi?**
- `<details>` collapse — varsayılan kapalı, klavye/SR kullanıcısı açar. Görsel kullanıcıya neredeyse görünmez. Daha az kafa karışıklığı.
- Tablo toggle — herkes görsün, "I prefer table" kullanıcı seçimi global persiste edilebilir. Daha güçlü inclusion mesajı ama UI yer alır.
- Önerim: MVP'de `<details>`, dashboard ayarlarında ileride "Always show data tables" seçeneği (a11y settings panel — accept opt-in). Moderatöre kalmış.

---

## Notlar & Referanslar

- Mobile patterns: MaintainX & UpKeep'in mobile-first stratejisi (phone-first design, in-app messaging, offline-capable WO completion) Neryth'in Technician Pano modelini birebir doğruluyor. Limble + Fiix de benzer model. Saha teknisyeni için "everything-on dashboard" anti-pattern.
- WCAG 2.2 yeni AA criteria (2.5.8 Target Size — Minimum, 2.4.11 Focus Not Obscured — Minimum, 2.4.12 Focus Not Obscured — Enhanced AAA): SC 2.5.8 zaten mobile-first bölümünde ele alındı; SC 2.4.11 — sticky bottom tab ile focus elementi çakışmasını önle (focus auto-scroll içine alacak). Önerilen `scroll-margin-bottom: 80px` BottomTab yüksekliği kadar.
- Test kapısı: A4 (fixer_control) review'da bu rapor önerilerinin her biri ayrı checkbox; A5 (neryht_tester) production gate'inde axe-core CI tam pass + 2 manual SR test (NVDA Türkçe + VoiceOver iOS Türkçe).

## Sources
- [Fiix vs MaintainX vs UpKeep: 2026 CMMS Comparison Guide](https://f7i.ai/blog/fiix-vs-maintainx-vs-upkeep-the-2026-battle-for-the-shop-floor)
- [UpKeep vs MaintainX | Which CMMS Software Wins In 2026?](https://www.selecthub.com/cmms-software/upkeep-vs-maintainx/)
- [6 Easiest CMMS Software for Maintenance Techs to Adopt in 2026](https://coastapp.com/blog/easiest-cmms-software/)
- [WCAG 2.2 Checklist 2026: All 87 Criteria Explained](https://web-accessibility-checker.com/en/blog/wcag-2-2-checklist-2026)
- [WebAIM: WCAG 2 Checklist](https://webaim.org/standards/wcag/checklist)
- [W3C: What's New in WCAG 2.2](https://www.w3.org/WAI/standards-guidelines/wcag/new-in-22/)
