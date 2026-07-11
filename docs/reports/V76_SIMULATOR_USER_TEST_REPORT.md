# Neryth V7.6 — Simülatör Kullanıcı Testi Raporu

**Tarih:** 2026-07-11  
**Branch:** `codex/user-testing-ux-audit`  
**Test edilen kaynak:** `8dd324f` tabanlı yerel güncel HEAD  
**Persona:** Tenant ADMIN — `Demo Operations Admin`  
**Yüzey:** Yerel frontend + backend, seed tenant ve disposable `Codex UX Audit` tenant, Codex in-app browser simülasyonu

> **Kapsamlı tur güncellemesi:** İlk 14-route smoke turundan sonra disposable tenant üzerinde 41 route/redirect yüzeyi, 5 canlı tenant rolü, 11 sektör fixture'ı, desktop/mobile, light/dark ve keyboard matrisi çalıştırıldı. Aşağıdaki “Kapsamlı Tur” bölümü ilk turdaki sınırlı sonuçların yerine geçer.

## Yönetici özeti

İlk turda bulunan create-deep-link, RBAC, mobil focus, form label ve task-surface problemleri düzeltildi. İkinci hardened tur; auth payload, facility senkronizasyonu, create-form varsayılanı ve sector terminology katmanında dört ek kusur buldu. Bunlar da kod ve regresyon testleriyle kapatıldı. Nihai disposable-tenant tekrar koşusu ve release gate sonucu bu raporun final doğrulama ekinde yer alacaktır.

## Test kapsamı

- Login, logout yüzeyi ve korumalı rota davranışı
- Dashboard onboarding, facility context, hızlı aksiyonlar, KPI, takvim, activity, action center, predictive alan
- Work Orders, Maintenance, SLA, Checklists, Facilities, Inventory, Suppliers, Purchase Orders, Manuals, Reports, Personnel, Settings, Account
- Oluşturma deep-link'leri: Work Order, Maintenance, Facility, Personnel
- Desktop DOM/a11y taraması; 390x844 mobil uzman turu
- Console warning/error taraması
- Repo E2E paketi: `npm run test:e2e`

## Fonksiyonel hatalar

### UT-01 — P1 — Dashboard “Yeni Bakım” hızlı aksiyonu oluşturma akışını açmıyor

- **Adımlar:** Dashboard > `Yeni Bakım` (`/maintenance?create=true`).
- **Beklenen:** Yeni bakım formu/modalı otomatik açılır.
- **Gerçek:** Maintenance listesi açılıyor; create arayüzü yok.
- **Etki:** Ana CTA kullanıcıyı yanlış beklentiyle liste ekranına bırakıyor.
- **Kabul kriteri:** Query param işlensin veya link gerçek create route'una yönlensin; E2E testi modal/form görünürlüğünü doğrulasın.

### UT-02 — P1 — Dashboard “Yeni Tesis” hızlı aksiyonu oluşturma akışını açmıyor

- **Adımlar:** Dashboard > `Yeni Tesis` (`/facilities?create=true`).
- **Beklenen:** Yeni tesis formu/modalı açılır.
- **Gerçek:** Facilities listesi açılıyor; create arayüzü yok.
- **Kabul kriteri:** Deep-link idempotent biçimde create deneyimini açmalı; refresh/back davranışı test edilmeli.

### UT-03 — P1 — Dashboard “Yeni Personel” hızlı aksiyonu oluşturma akışını açmıyor

- **Adımlar:** Dashboard > `Yeni Personel` (`/personnel?create=true`).
- **Beklenen:** Personel ekleme/davet formu açılır.
- **Gerçek:** Personel listesi açılıyor; create arayüzü yok.
- **Kabul kriteri:** Yetkili ADMIN için create yüzeyi açılmalı; yetkisiz rolde CTA hiç gösterilmemeli.

### UT-04 — P1 — Mobil Work Orders birincil aksiyonu isimsiz `+` ikonuna düşüyor

- **Kanıt:** `New Work Order` metni mobilde gizleniyor; butonda `aria-label` yok.
- **Etki:** Ana görev keşfedilebilir değil; ekran okuyucu adı yok.
- **Kabul kriteri:** 320–430 px'te görünür kısa label veya erişilebilir isimli 44x44 hedef.

### UT-05 — P1 — Work Order liste satırları semantik link/button değil

- **Kanıt:** Satırlar `motion.div + onClick` ile detay sayfasına gidiyor.
- **Etki:** Klavye ile ulaşılamıyor; yeni sekme/link kopyalama ve screen-reader navigasyonu kayboluyor.
- **Kabul kriteri:** Gerçek `<Link>`/semantik etkileşim, görünür focus ve Enter aktivasyonu.

### UT-06 — P2 — Birden çok filtre/input benzersiz erişilebilir isim taşımıyor

- **Kanıt:** Canlı DOM taramasında Work Orders 4, Maintenance 2, Purchase Orders 3, Manuals 2, Reports 4 adsız kontrol sayıldı. Özellikle filtre combobox'ları ayırt edilemiyor.
- **Etki:** Ekran okuyucu kullanıcı hangi kontrolün status/type/priority/facility olduğunu anlayamaz.
- **Kabul kriteri:** Her kontrol `label`, `aria-label` veya `aria-labelledby` ile benzersiz ad taşımalı; sonuç sayısı `aria-live` ile bildirilmeli.

### UT-07 — P2 — Bazı mobil/touch hedefleri güvenli boyutun altında

- **Kanıt:** 18x18 info, 23x23 takvim yönü, 28–33 px toolbar kontrolleri görüldü.
- **Etki:** Saha ve tek elle kullanımda yanlış dokunma riski.
- **Kabul kriteri:** Tüm hedefler WCAG 2.5.8 minimum 24x24; önemli touch aksiyonları 44x44.

### UT-08 — P2 — Dashboard'ta facility seçilmeden predictive alan dead-end durumda

- **Kanıt:** Predictive bölüm `Tesis Seçin` status'u gösteriyor; kullanıcıyı doğrudan çözüme götüren bağlamsal CTA yok.
- **Etki:** Kullanıcı neden veri görmediğini anlıyor fakat aynı bağlamda ilerleyemiyor.
- **Kabul kriteri:** Inline facility selection veya açık `Tesis seç` aksiyonu; seçildikten sonra loading/empty/error ayrımı.

### UT-09 — P3 — React Router v7 geçiş uyarıları console'u kirletiyor

- **Kanıt:** `v7_startTransition` ve `v7_relativeSplatPath` future flag uyarıları.
- **Etki:** Kullanıcıyı doğrudan bozmaz; upgrade borcu ve gerçek warning'lerin görünürlüğünü azaltır.
- **Kabul kriteri:** Upgrade değerlendirmesi yapılıp flag'ler kontrollü etkinleştirilmeli veya v7 migrasyon planına bağlanmalı.

## Gözlemler — hata değil ama risk

- Login formu kaynak kodda doğru `htmlFor/id` bağlantısına sahip. İlk simülatör locator denemesinde dil state'i değiştiği için görülen erişim sorunu ürün hatası olarak sınıflandırılmadı.
- Browser viewport override gerçek layout viewport'unu değiştirmedi; mobil ölçümler bağımsız UI/UX uzmanının 390x844 canlı turuyla doğrulandı.
- E2E kapsamı auth, liste yükleme, SLA modalı, checklist sayfası ve facility header'ı doğruluyor; dashboard quick-action, keyboard navigation, responsive ve a11y regresyonlarını kapsamıyor.

## Doğrulama sonuçları

| Kontrol | Sonuç |
|---|---|
| Yerel backend DB bağlantısı | Geçti |
| Yerel frontend | Geçti |
| ADMIN login | Geçti |
| 14 ana rota yükleme | Geçti |
| Work Order create deep-link | Geçti |
| Maintenance/Facility/Personnel create deep-link | **Kaldı** |
| Console runtime error | Yok |
| Console warning | 2 React Router future warning |
| `npm run test:e2e` | **9/9 geçti** |

## Önerilen regresyon testleri

1. Dört dashboard quick-action için parametrik E2E: tıklama sonrası doğru form/modal.
2. Work Order satırında Tab + Enter navigasyonu.
3. Tüm filtrelerin erişilebilir adlarını doğrulayan axe/role testi.
4. 390x844 ve 320x568 responsive smoke; yatay overflow ve CTA adı.
5. Empty/no-results/error/permission/loading fixture testleri.

## Kapsamlı Tur — Coverage ve sonuçlar

### Fixture

- Company: `codex-ux-audit-20260711` (`trial`, enterprise limitleri)
- Roller: ADMIN, MANAGER, TECHNICIAN, VIEWER, REQUESTER
- Tesisler: 11 sektörün her biri için bir facility, system ve asset
- Viewport: 1440×900 ve 390×844 canlı; 768/320 kaynak ve responsive kontrat incelemesi
- Tema: light + dark
- Etkileşim: mouse/touch ölçümü + keyboard tab sırası

### Route envanteri

Public auth lifecycle, onboarding, dashboard; facility list/detail/setup; work-order list/detail/create; maintenance; inventory; suppliers; manuals; personnel; account; devices; reports; purchase orders; SLA; checklists; certificates; surveys; compliance; fleet; scan redirect; redirect ve 404 dahil **41 route/yüzey** envantere alındı. Settings ayrıca `facilityTypes`, `ranks`, `maintenanceTypes`, `terminology`, `language`, `apiIntegrations`, `feedback`, `demoData` ve koşullu `branding` alt yüzeylerine ayrıldı.

### Yeni kesin fonksiyonel/erişilebilirlik bulguları

#### UT-10 — P1 — Mobilde kapalı sidebar klavye odağında kalıyor

- **Adımlar:** 390×844 herhangi bir protected route > sidebar kapalı > Tab.
- **Gerçek:** İlk odak `Kapat`, ardından görünmeyen sidebar'ın 14+ linki; kullanıcı ana içeriğe ulaşamıyor.
- **Beklenen:** Kapalı drawer descendants `inert`/tab sırası dışında; açılınca focus menuye, kapanınca trigger'a döner.

#### UT-11 — P1 — Settings mobil sekmeleri görünmeden kırpılıyor

- **Gerçek:** `Terminoloji` kısmen görünüyor; sonraki API/Feedback/Demo sekmeleri görünmez. Document-level overflow olmadığı için kullanıcı devamını keşfedemiyor.
- **Kabul:** Mobil vertical nav/select/accordion veya görünür scroll affordance; aktif tab daima görünür.

#### UT-12 — P1 — Facility Detail mobil header aksiyonları kırpılıyor

- **Gerçek:** QR görünürken sonraki `Etiketleri Yazdır` viewport dışına kesiliyor; sistem satırı aksiyonları küçük ve çakışıyor.
- **Kabul:** Header action wrap/overflow menu; clipped CTA sıfır; row actions 44 px.

#### UT-13 — P1 — Reports tarih alanları ve touch hedefleri erişilebilir değil

- Desktop: 12/12 görünür kontrol 44 px altında; iki tarih input'u adsız.
- Mobile: 9/12 kontrol 44 px altında.
- **Kabul:** `Başlangıç tarihi`/`Bitiş tarihi` label, fieldset/legend ve 44 px touch target.

#### UT-14 — P1 — Purchase Order Create formunda altı adsız kontrol

- Icon button, Notes, Part Search, Description, Quantity ve Unit Price programatik isim taşımıyor; 7/11 kontrol 44 px altında.
- **Kabul:** Her field computed accessible name; unit/currency describedby; satır kaldırma butonu hedef satırı adlandırır.

#### UT-15 — P1 — SLA create modal alan amaçlarını kaybediyor

- `Ad` placeholder'a düşüyor; response/resolution spinbutton'ları amaç yerine yalnız `120`/`1440` değeriyle okunuyor.
- **Kabul:** `label-for/id`, unit description, `aria-invalid` ve announced error.

#### UT-16 — P1 — Checklist create/clone erişilebilirlik ve native prompt sorunu

- Description ve field type adsız; reorder/delete iconları adsız. Clone adı native `prompt()` ile alınıyor.
- **Kabul:** Marka içi modal, keyboard reorder, pozisyon duyurusu; native prompt/alert/confirm sıfır.

#### UT-17 — P1 — Facilities kontrol hedefleri yaygın biçimde küçük

- Desktop ana içerikte ölçülen 35/35 kontrol 44 px altında.
- **Kabul:** Icon hitbox 44 px; desktop text action min 40, touch min 44.

#### UT-18 — P2 — Personnel mobilde “çift tıklayın” talimatı veriyor

- Touch kullanıcıya desktop etkileşimi öneriliyor.
- **Kabul:** Coarse pointer'da açık `Düzenle` action/menu; keyboard Enter desteği.

#### UT-19 — P2 — Türkçe oturumda görünür/gizli İngilizce sızıntıları

- Mobile bottom nav: `More`.
- Notification accessible name: `Open notifications`.
- **Kabul:** `Daha Fazla` ve yerelleştirilmiş aria/title; i18n gate gizli accessible copy'yi de tarar.

#### UT-20 — P1 — Global rate limiter normal kapsamlı turu tüm oturumlar için kilitliyor

- Hızlı ama meşru çok-rol route taraması 500/15 dk sınırını doldurdu; `/auth/me` dahil tüm oturumlar 429 oldu.
- **Risk:** Tek istemci/audit trafiği aynı IP arkasındaki kullanıcıları geçici olarak kilitleyebilir; auth ve ordinary API ayrımı yetersiz.
- **Kabul:** Login/brute-force limiter ayrı; authenticated read limiter user+tenant/IP bileşimiyle; 429 kontratı ve retry-after görünür UX.

#### UT-21 — P2 — Vite `coverage/` reload storm manuel testi kararsızlaştırıyor

- Generated coverage dosyaları yüzlerce page reload tetikleyerek form/login state'ini kesiyor.
- **Kabul:** Vite watch ignore içinde coverage/playwright-report/test-results; test sırasında beklenmedik reload sıfır.

#### UT-22 — P1 — Düşük roller ADMIN dashboard aksiyonlarını görüyor

- TECHNICIAN, VIEWER ve REQUESTER için `Yeni İş Emri`, `Yeni Bakım`, `Yeni Tesis`, `Yeni Personel`; ayrıca personel daveti ve SLA setup adımları görünür.
- **Etki:** VIEWER deny-write ilkesine rağmen write affordance; REQUESTER ve TECHNICIAN için yanlış görev modeli.
- **Kabul:** Dashboard quick action ve setup checklist rol/permission matrisinden üretilir; gizli aksiyon direct URL/API'de de reddedilir.

#### UT-23 — P1 — REQUESTER doğrudan Work Order create modalını açabiliyor

- **Adım:** REQUESTER login > `/work-orders?create=true`.
- **Gerçek:** Tüm `Yeni İş Emri` formu açılıyor; facility eksikliği nedeniyle submit disabled olsa da route/UI yetkisiz akışı sunuyor.
- **Kabul:** UI guard + backend permission guard; REQUESTER yalnız kendi bakım talebi use case'ine yönlendirilir.

#### UT-24 — P2 — Sidebar erişilemeyen modülleri düşük rollere gösteriyor

- REQUESTER: Reports ve Purchase Orders linkleri görünür, tıklayınca sessizce dashboard'a döner.
- TECHNICIAN/VIEWER/REQUESTER: SLA ve Checklists linkleri görünür, guard sessiz redirect yapar.
- **Kabul:** Navigation aynı permission/feature registry'den türetilir; denied route açıklayıcı 403/permission state verir.

#### UT-25 — P2 — 429 sırasında dashboard yanıltıcı normal değerler gösteriyor

- Global limiter tetiklendiğinde auth/facility/branding/widget istekleri 429 olurken dashboard kısmen boş ve bazı yüzeylerde `100%` benzeri normal görünümlü fallback değerlerle render edildi.
- **Kabul:** Partial API failure açık stale/error state; retry-after; sentetik sağlıklı KPI gösterilmez.

### Canlı doğrulanan sağlam davranışlar

- ADMIN login ve ana protected shell.
- ADMIN, TECHNICIAN, VIEWER ve REQUESTER login.
- Work Orders listesi ve `?create=true` modalı.
- Purchase Orders `/create` → `/new` redirect.
- SLA ve Checklist empty state + create modal açılışı.
- 404 recovery yüzeyi.
- Dark mode temel background/text/border token geçişi; belirgin runtime error yok.
- İncelenen route'larda document-level yatay overflow yok. Bazı yüzeylerde sorun overflow değil, içeriğin sessizce kırpılması.

### Doğrulanamayan veya bloke kalan alanlar

- Feature-gated Fleet/Certificates/Surveys/Compliance populated CRUD: facility picker/API kararsızlığı ve feature context yüzünden içerik üretmedi.
- MANAGER oturum değişimi: reload storm sırasında eski ADMIN shell state'i kaldı; kesin guard bypass olarak sınıflandırılmadı.
- Offline queued writes, race/conflict ve dosya lifecycle: global limiter/dev reload storm nedeniyle güvenilir tekrar üretim tamamlanamadı.
- 11 sektörün fixture'ı oluşturuldu; ancak facility picker bazı seçenekleri stabil sunmadığı için tüm sector gate kombinasyonları “geçti” sayılmadı.
- Negatif facility izolasyonu: fixture'ın beş rolü tüm 11 facility'ye atanmış olduğundan atama-dışı UUID testi yapılamadı.

Bu alanlar raporda başarı olarak gösterilmez; uygulama planında önce test altyapısı blokajları kaldırıldıktan sonra tekrar koşulmalıdır.

## Post-fix hardened regresyon bulguları

### UT-26 — P1 — TECHNICIAN rank permission'ları auth payload'ında kayboluyor — KAPATILDI

- **Gerçek:** Fixture rank'ında `WORK_ORDER_CREATE` bulunmasına rağmen login ve `/auth/me`, rank içinden yalnız `id/name/level/canApprove` döndürüyordu. UI teknisyeni yetkisiz sanıyor; dashboard/create affordance'ları kayboluyordu.
- **Düzeltme:** Login ve `/auth/me` rank select'ine permissions ve yönetim capability alanları eklendi.
- **Kanıt:** Auth route unit assertion + canlı teknisyen deep-link tekrar testi.

### UT-27 — P2 — Work Orders local facility filtresi global switcher'ı izlemiyor — KAPATILDI

- **Gerçek:** Sayfa açılırken seçili facility bir kez kopyalanıyor; header'da facility değişse de liste eski scope'ta kalıyordu.
- **Düzeltme:** `currentFacility.id` değişiminde local filtre senkronize ediliyor.
- **Kanıt:** Zustand store değişimini simüle eden WorkOrders regresyon testi.

### UT-28 — P1 — Certificate/Survey create yanlış facility ile başlıyor — KAPATILDI

- **Gerçek:** Formlar global seçili facility yerine `facilities[0]` kullanıyor; MARITIME bağlamından AGRICULTURE certificate isteği atıp 403 üretiyordu.
- **Düzeltme:** Varsayılan önceliği `currentFacility → primary/preferred → first accessible` yapıldı.
- **Kanıt:** Canlı create-form tekrar turu.

### UT-29 — P2 — Eksik sector override console'u warning ile dolduruyor — KAPATILDI

- **Gerçek:** `terminology.sectors.MARITIME.fleet` locale dosyasında yokken fallback verilse bile i18next missing-key warning üretiyordu.
- **Düzeltme:** Sector override yalnız `i18n.exists()` doğrulamasından sonra çevriliyor; eksik optional override doğrudan güvenli fallback kullanıyor.
- **Kanıt:** `useTerminology` 39 test ve canlı console taraması.

## Güvenlik/regresyon turunda kullanıcı etkili bulunan ek hatalar

- Dashboard stats/recent activity ADMIN altı rollerde company-wide facility verisine taşabiliyordu; tüm non-admin sorgular ve cache anahtarları assignment scope'una alındı.
- VIEWER/REQUESTER, hatalı rank permission ile mutation endpoint'lerine yükselebiliyordu; global deny-write tabanı eklendi.
- Work Order UUID'si bilinen başka facility kayıtlarında status/complete/assign/checklist/delete mutation riski vardı; bütün mutasyonlara parent facility access doğrulaması eklendi.
- Checklist child UUID'si parent work order'a bağlanmadan silinebiliyordu; composite `id + workOrderId` koşulu eklendi.
- Certificate create/update/delete ve company-wide expiry mutasyonunda facility/rol sınırı eksikti; current/target facility kontrolleri ve ADMIN-only reconciliation uygulandı.
- Disposable audit wrapper'ı kendi güvenlik opt-in'ini set ediyordu; dışarıdan açık acknowledgement ve read-only DB fingerprint zorunlu hale getirildi.

## Final post-fix kullanıcı testi sonucu

**Sonuç: PASS**

- Hardened disposable workflow: **15/15 E2E**, 17.7 saniye, exit 0.
- TECHNICIAN rank permissions ve Work Order create deep-link canlı geçti.
- Global facility değişimi Work Orders filtresine anında yansıdı.
- Certificate/Survey create, seçili MARITIME facility ile açıldı; yanlış-facility 403 oluşmadı.
- MARITIME terminology missing-key warning: **0**; console error: **0**.
- 1440/390, light/dark, keyboard/focus restore, Settings mobile nav, Facility Detail clipping, form label ve dirty-guard matrisi geçti.
- İki nonce-owned disposable tenant cleanup sonucu: `companies=0`, `users=0`, `facilities=0`.
- Production verisine dokunulmadı.

Bilinen non-blocking çıktı: test ortamında iki React Router v7 future warning devam ediyor (UT-09).

### UT-30 — P1 — Maintenance create deep-link düşük rollerde açılabiliyor — KAPATILDI

- **Bulgu kaynağı:** Immutable patch coverage için eklenen davranış testi.
- **Gerçek:** Maintenance CTA ve `?create=true` hook'u `MAINTENANCE_CREATE` permission guard'ı kullanmıyordu; VIEWER/REQUESTER modalı açabiliyordu.
- **Düzeltme:** CTA, empty-state CTA, query hook ve modal aynı `canWriteWithPermission(user, 'MAINTENANCE_CREATE')` kararına bağlandı.
- **Kanıt:** REQUESTER, VIEWER ve izinsiz TECHNICIAN negatif testleri dahil Maintenance 5/5 PASS.
