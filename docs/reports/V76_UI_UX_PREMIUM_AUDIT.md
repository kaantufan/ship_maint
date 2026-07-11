# Neryth V7.6 — UI/UX Premiumlaştırma Denetimi

**Tarih:** 2026-07-11  
**Yöntem:** Bağımsız UI/UX uzmanı subagent + canlı desktop/mobile inceleme + repo token/motion taraması + birincil web kaynakları

## Yönetici özeti

Neryth'in Nordic Light tabanı temiz ve güvenilir; sidebar grupları, facility context ve temel liste/filtre kalıpları anlaşılır. Ancak ürün şu an “iyi yapılmış admin template” ile “premium operasyon ürünü” arasında. Sorun daha az gradient veya daha çok animasyon değil; operasyonel önceliklerin eşit ağırlıklı widget'lar arasında kaybolması. Premium yön; daha güçlü bilgi mimarisi, kontrollü yoğunluk, domain'e özgü veri bağlamı, semantik etkileşim ve güvenilir AI açıklanabilirliği olmalı.

## Tasarım ilkesi

> Premium = daha fazla efekt değil; daha az belirsizlik, daha iyi önceliklendirme ve daha güvenilir operasyon sinyali.

AI-slop görünümünden kaçınmak için mor/cyan gradient, glassmorphism, glow, sürekli pulse, dev sloganlar ve veri yokken sahte chart kullanılmamalı. Asset ID, facility scope, SLA clock, assignee, due date, audit trail, confidence ve source window görünür olmalı.

## Öncelikli bulgular

### UX-01 — P0 — Mobil create aksiyonu anlamını kaybediyor

Work Orders CTA mobilde yalnız `+` kalıyor ve accessible name taşımıyor. Kısa görünür label veya 44x44 FAB + doğru `aria-label`; tercihen header altı tam genişlik primary action kullanılmalı.

### UX-02 — P1 — Dashboard widget vitrini, “bugünün operasyonu” değil

Onboarding, dört KPI, büyük takvim, aktiviteler, action center ve dört predictive kart aynı ağırlıkta. Role-based “Today” katmanı kurulmalı: kritik/overdue, bana atanan/aksiyon bekleyen, bugün-yaklaşan, health trend. Veri yetersiz predictive kartlar tek bir prerequisite kartına indirilmeli.

### UX-03 — P1 — KPI'lar karar değerini kodlamıyor

Draft/Open/In Progress/Completed/Overdue eş boy; sıfırlar bile aynı alanı kaplıyor. Overdue/Critical/In Progress ana sinyal, diğerleri secondary metric olmalı. KPI tıklaması aktif filtreyi uygulamalı ve seçimi görünür yapmalı.

### UX-04 — P1 — Liste satırları klavye ve link semantiğini kaybediyor

`motion.div + onClick` yerine gerçek link; focus-visible outline; yeni sekme ve URL kopyalama desteği gerekli.

### UX-05 — P1 — Mobil filtre stack'i listeyi aşağı itiyor

Search kalıcı, diğer filtreler `Filters (n)` bottom sheet/drawer içinde olmalı. Sık status filtreleri chip; aktif filtreler removable chip + Clear all; state URL query'de kalmalı.

### UX-06 — P1 — Dokunma hedefleri küçük

Görsel ikon 16–18 px kalabilir, hit area desktop min 36, touch 44; tooltip ve accessible name zorunlu.

### UX-07 — P1 — Setup guide kalan işi seçmiyor

4/5 tamamlandığında yalnız next-best-action açık; tamamlananlar collapse altında. %100'de otomatik minimize ve Help içinden geri çağırma.

### UX-08 — P1 — Predictive/AI güven modeli görünmüyor

Her insight facility scope, data window, last updated, confidence, `Why this?`, önerilen aksiyon ve feedback taşımalı. Güven düşükse prediction gösterilmemeli. AI ayrı neon estetikle markalanmamalı.

### UX-09 — P2 — Desktop listeler geniş ama düşük yoğunluklu

1280–1440 max-width kontratı; gerçek kolonlar: ID/title, status, priority, assignee, due, SLA, facility, actions. Comfortable/compact density seçimi.

### UX-10 — P2 — Filtre label'ları eksik

Her select benzersiz label; sonuç sayısı `aria-live="polite"`; label-in-name uyumu.

### UX-11 — P2 — Motion dili dağınık

Kart hover lift/glow kaldırılmalı. Motion token'ları: micro 120ms, panel 180ms, modal 220ms; yalnız state/continuity için opacity + 4/8px translate. `prefers-reduced-motion` guard korunmalı.

### UX-12 — P2 — State sistemi bağlamsal değil

First-use (tek CTA), no-results (clear filters), permission (request access), system error (retry + reference ID), loading (skeleton) ayrı kontratlar olmalı. Work Orders empty state dead-end olmamalı.

### UX-13 — P2 — Sidebar görevden çok modül odaklı

Role-based harita önerisi: Execute (My Work, Work Orders, Maintenance), Assets, Supply, Analyze, Admin. Desktop `/facilities` ve mobile `/my-facilities` kavramsal olarak hizalanmalı.

### UX-14 — P2 — Takvim yalnız renkle kodluyor

Renk + ikon/outline/pattern; event count ve `+N`; keyboard focus popover; mobil varsayılan week agenda.

### UX-15 — P3 — Mikrocopy ve demo data jenerik

“Insufficient data” yerine eylem odaklı domain copy: “Cost forecast için 3 aylık dönem daha gerekli.” Prod demo tenant'ında `deneme`, `aaa` gibi placeholder kayıtlar bulunmamalı.

## Premium görsel sistem kontratı

| Alan | Öneri |
|---|---|
| Spacing | 4 px base; gutter 16/24/32; section 24/32; card 16/20 |
| Radius | card 8, button 6, input 11, modal 16 |
| Type | page 28–30, section 18–20, body 14, metadata 12 |
| Color | tek accent; status yalnız semantic token; light flat, dark kontrollü depth |
| Buttons | sayfa başına bir primary; secondary/ghost; destructive consequence copy |
| Scope map | sidebar=ürün haritası, breadcrumb=konum, facility switcher=veri kapsamı |

## Animasyon kontratı

- Animasyon “ne değişti, nereden geldi, nereye gitti?” sorusunu cevaplamıyorsa kaldır.
- Drawer/modal 180–220ms; dropdown 120–160ms; button press 120ms/1px.
- Sayı değişimi kısa highlight/fade; count-up şovu yok.
- Kanban drag placeholder + drop affordance + undo.
- Parallax, sürekli glow/pulse ve staggered dashboard entrance yok.

## Kaynak dayanağı

- [W3C WCAG 2.2 — Target Size Minimum](https://www.w3.org/WAI/WCAG22/Understanding/target-size-minimum)
- [W3C WCAG 2.2 — Focus Appearance](https://www.w3.org/WAI/WCAG22/Understanding/focus-appearance)
- [IBM Carbon — Empty States](https://carbondesignsystem.com/patterns/empty-states-pattern/)
- [IBM Carbon — Loading](https://carbondesignsystem.com/patterns/loading-pattern/)
- [Atlassian Design — Spacing](https://atlassian.design/foundations/grid-beta/applying-grid)
- [Atlassian Design — Motion](https://atlassian.design/foundations/motion)
- [Linear — Invisible Details](https://linear.app/now/invisible-details)

Carbon'ın state rehberi boş alanın kullanıcıyı dead-end'e bırakmamasını ve tek bağlamsal next step vermesini; loading rehberi skeleton/progressive loading kullanımını destekliyor. Atlassian spacing sistemi küçük component içi aralıklarla büyük layout aralıklarını token seviyesinde ayırıyor. W3C hedef/focus rehberi touch ve klavye bulgularının kabul kriterlerini belirliyor.

## Başarı ölçütleri

- İlk viewport'ta en kritik üç aksiyon ve tek primary CTA.
- “Bugün ne yapmalıyım?” sorusuna 5 saniye içinde cevap.
- 320–430 px'te ana görev görünür ve accessible.
- Adsız form kontrolü ve keyboard-interactive `div` sayısı sıfır.
- Veri yetersizliğinde dört AI placeholder kartı yerine tek yönlendirici prerequisite state.
- Kullanıcı testinde create/assign/close-work-order akışlarının görev başarı oranı ≥ %90.

## Kapsamlı canlı doğrulama eki

İlk rapordaki Dashboard/Work Orders odaklı uzman değerlendirmesi, bütün tenant route'larının statik incelemesi ve disposable tenant canlı turuyla genişletildi.

### Canlı doğrulanan P1 bulgular

- Kapalı mobil sidebar'ın focus order'da kalması.
- Settings sekmelerinin 390 px'te hidden clipping yapması.
- Facility Detail header ve row action'larının mobilde kırpılması/sıkışması.
- Reports, Purchase Order Create, SLA ve Checklist alanlarında programatik label eksikleri.
- Facilities yüzeyinde sistemik küçük hit-area kullanımı.
- Uzun formlarda error summary, dirty-state guard ve draft kontratının görünmemesi.
- Purchase Order/Facility kartlarında semantik link yerine click-container riski.
- SLA ve Checklist kaynaklarında toplam 46 İngilizce fallback literal.
- Facility/Certificate/Survey/Fleet yüzeylerinde Nordic kontratını aşan dekoratif motion yoğunluğu.

### Sayfa kümelerine özel premium yön

| Yüzey | Jenerik şablon yerine önerilen domain yüzeyi |
|---|---|
| Facility Detail | Overview / Systems & Assets / Measurements / BOM / QR deep-link sekmeleri |
| Inventory | Stock movement ledger + shortage exceptions + barcode affordance |
| Certificates | Expiry timeline + renewal next action |
| Purchase Orders | Draft→Submitted→Approved→Ordered→Received lifecycle stepper |
| Compliance | Obligation→evidence→owner→due date zinciri |
| SLA | Priority matrix + human duration + breach impact preview |
| Checklists | Keyboard-reorderable field cards + live preview |
| Surveys | Severity-driven findings queue + activity timeline |
| Settings | Organization / Taxonomy / Roles / AI / Feedback adreslenebilir alt-nav |

### Canlı çürütülen varsayımlar

- Dark mode temel token/kontrast geçişi bozuk değil.
- Genel document-level horizontal overflow yok. Asıl problem bazı container'ların overflow göstermeden aksiyonları kırpması.

### Global mobil kontrat

- Closed overlays `inert`; focus trap + focus restore zorunlu.
- 390/320 px'te tek primary action, 44 px touch target.
- Yatay tab/filter sırası ancak görünür affordance ve active-item auto-scroll ile.
- Mobile tablolar kritik alanları stacked row/card olarak gösterir; secondary alan progressive disclosure.
- Pointer-coarse ortamda double-click/hover-only talimat yok.

### Global erişilebilir copy kontratı

Görünür metin kadar `aria-label`, `title`, tooltip, placeholder ve screen-reader-only copy de i18n parity kapsamına alınmalıdır. `More` ve `Open notifications` sızıntıları mevcut gate'in bu katmanı tam kapsamadığını gösteriyor.
