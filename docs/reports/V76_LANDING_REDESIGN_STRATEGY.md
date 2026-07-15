# Neryth Landing V7 — “Living Maintenance Blueprint” Redesign Strategy

**Tarih:** 2026-07-14
**Durum:** Tasarım/ürün stratejisi; uygulama başlamadı
**Girdi:** V6 ZIP audit + 48 browser renderı + UX Council + motion/image + teknik audit
**Seçilen yön:** **Living Maintenance Blueprint / Field Signal**

## 1. Tasarım brief'i

Neryth'in landing page'i “CMMS özelliklerini listeleyen güzel bir sayfa” olmamalı. Kullanıcı daha demo istemeden ürünün mantığını hissetmeli:

> **Bir arıza sinyali, aynı kimliği koruyarak iş emrine, doğru teknisyene, saha kanıtına ve yönetim kararına dönüşür. Neryth sektörün dilini değiştirir; kayıt zincirini bozmaz.**

V6'dan korunacaklar:

- sıcak endüstriyel editoryal karakter,
- amber–petrol kontrastı,
- keskin geometri ve hairline sistemi,
- “Bakımın dili…” marka tezi,
- gerçek saha bağlamı,
- abartılı sertifika/fiyat uydurmama dürüstlüğü.

V6'dan çıkarılacaklar:

- birbirinden kopuk reveal/parallax numaraları,
- sürekli aurora/spinner/autoplay,
- generic scripted dashboard mock'ları,
- 11 tekrarlı sektör bloğu,
- fake conversion ve placeholder proof,
- public tweak/edit modu,
- beş fontlu tema denemeleri,
- doğrulanmamış legal/security claim'leri.

## 2. Neden bu yön?

### Değerlendirilen üç yaratıcı yön

| Yön | Güçlü taraf | Risk | Karar |
|---|---|---|---|
| A — Living Maintenance Blueprint | Ürünü tek nesne sürekliliğiyle anlatır; gerçek WOW üretir | Motion disiplin ve sanitised UI ister | **Seçildi** |
| B — Industrial Field Journal | Editoryal ve premium; içerik/case study için güçlü | Ürün etkileşimi geri planda kalabilir | Resources/case study diline ayrıldı |
| C — Sector Control Room | 11 sektörü hızlı karşılaştırır; teknik görünür | Generic dashboard/“command center” klişesine yaklaşır | Sector configurator bölümüne indirildi |

Seçilen yön, Council çatışmalarını birlikte çözüyor:

- sade ana sayfa ↔ teknik evaluator: tek kısa hikâye, derin sayfalara progressive disclosure,
- 11 sektör ↔ mobil uzunluk: tek configurator + crawlable deep route,
- WOW ↔ a11y/performance: user-driven motion + statik reduced-motion eşleniği,
- pazarlama ↔ güven: gerçek/sanitised UI ve kanıt tarihi,
- marka sineması ↔ dürüstlük: AI atmosferde; ürün/kurucu/müşteri kanıtında değil.

## 3. Marka ve tema sistemi

### 3.1 Görsel karakter

Ana ifade: **“Warm industrial precision.”**

- Kâğıt yüzey: steril beyaz değil, hafif sıcak mineral ton.
- Koyu yüzey: siyah değil, petrol/oksit tonu.
- Amber: dekoratif neon değil, bakım lambası/uyarı/kanıt çizgisi.
- Çizgiler: blueprint/grid metaforu; her yerde değil, state ve ölçüm bağlamında.
- Fotoğraf: gerçek materyal, yoğuşma, çizik, yağ, metal; yapay sis ve fantasy makine yok.
- UI: screenshot “floating glass card” olarak değil, gerçek iş akışının kanıtı olarak görünür.

### 3.2 Erişilebilir temel token önerisi

| Token | Değer | Kullanım | Ölçülen kontrast |
|---|---|---|---:|
| `--paper` | `#F7F3EA` | Ana açık zemin | — |
| `--ink` | `#142123` | Ana metin | 14.91:1 / paper |
| `--ink-muted` | `#5A6665` | İkincil küçük metin | 5.38:1 / paper |
| `--petroleum` | `#0B3D42` | Koyu panel | 11.93:1 / white |
| `--teal-link` | `#0F5E62` | Link/state | 6.78:1 / paper |
| `--amber` | `#D99614` | CTA/signal | 6.55:1, ink on amber |
| `--danger` | `#A7352C` | Hata | 5.95:1 / paper |
| `--success` | `#1F6B49` | Başarı | 5.82:1 / paper |
| `--line` | `#C9C1B4` | Hairline/boundary | non-text 3:1 testi ayrıca uygulanır |

Amber CTA'da beyaz yerine `--ink` kullanılmalı. Bu, V6'daki yaklaşık 3.99:1 hatayı kapatır ve marka rengini değiştirmeden daha sert bir endüstriyel karakter verir.

### 3.3 Tipografi

En fazla iki self-hosted aile:

1. Display + body için tek variable grotesk: Bricolage Grotesque veya lisans/provenance doğrulanmış eşdeğeri.
2. Data/ID için sistem monospace stack veya tek subset WOFF2.

Hanken + Space + Archivo kombinasyonu kaldırılmalı. Heading satırları 10–14 kelimeyi geçmemeli; body satırı 58–72 karakter; mono etiketler 11 px altına inmemeli.

### 3.4 Layout sistemi

- 12 kolon desktop, 6 tablet, 4 mobile.
- İçerik max-width: 1280 px; reading column: 720 px.
- Bölüm aralığı desktop 128–176 px, mobile 72–96 px.
- Keskin 0–4 px radius; pill yalnız status/metadata.
- Hairline sayısı sınırlı; her kutuya border çekmek yok.
- Container query ile product/sector component davranışı; yalnız global breakpoint'e yaslanma.

## 4. Yeni bilgi mimarisi

### 4.1 Üst navigasyon

Desktop:

`Ürün · Sektörler · Güven · Fiyatlandırma · Kaynaklar` + `Giriş` + `Demo planla`

Mobile:

Logo + kısa `Demo` CTA + menu button. Drawer gerçek dialog/navigation sözleşmesiyle çalışır.

### 4.2 Ana sayfa

1. Hero thesis
2. Doğrulanmış trust strip
3. Field truth / saha kanıtı
4. Sector atlas
5. One work order / imza ürün anlatısı
6. AI with receipts
7. Trust boundary
8. Proof veya dürüst beta metodu
9. Closing loop CTA

### 4.3 Derin sayfalar

| Sayfa | Yeni görev |
|---|---|
| Ürün | Rol tabanlı akışlar; modül kart duvarı değil |
| Sektörler | Tek karşılaştırma shell'i + 11 crawlable detay route/section |
| Fiyatlandırma | Beta kapsamı, kimler için, onboarding, sınırlar, sonraki adım |
| Güven | Yalnız doğrulanmış high-level controls + evidence date |
| Kaynaklar | Gerçek guide/case study/evaluator içerikleri; “yakında” mezarlığı değil |
| Hakkımızda | Gerçek ekip/kurucu; placeholder veya AI portre yok |
| İletişim | Gerçek demo state machine veya dürüst takvim/e-posta fallback'i |
| Legal | Ayrı TR/EN URL; counsel-approved content, doğru lang/hreflang |

## 5. Ana sayfa storyboard

Ana sayfa yaklaşık 8–10 viewport'luk hissedilir uzunlukta olmalı; fakat her sahne öncekinin nesnesini devraldığı için “yeni bir blok daha” hissi vermemeli.

### Sahne 0 — First paint

**Amaç:** JS gelmeden tez, CTA ve hero media görünür.

- Warm paper first paint; preloader yok.
- Wordmark ve H1 server/static HTML içinde.
- Amber signal 160°'lik tek giriş hareketi yapıp durur.
- Hero image LCP adayı olarak HTML'de keşfedilir; responsive source ve boyutları bellidir.

### Sahne 1 — Hero / 0–120vh

**Copy yönü:**

> Bakımın dili değişir.
> Kayıt zinciri değişmez.

Alt metin, 11 sektör ve facility-bazlı adaptasyonu tek cümlede açıklar. Primary CTA `Kendi senaryonla gör`; secondary `90 sn ürün turu`.

Motion:

1. H1 iki mask satırıyla 90 ms stagger.
2. Amber çizgi “kayıt zinciri” altından çıkar.
3. Scroll progress çizgiyi inspection frame'e dönüştürür.
4. Hero fotoğrafı frame içinden mask reveal ile açılır.
5. CTA pin olmaz; hero çıkınca küçük sticky demo action'a devreder.

Mobile: scroll scrub/pin yok; H1 → CTA → 4:5 hero, 240 ms mask entrance.

### Sahne 2 — Field truth / 120–210vh

Hero frame'i “sahada kanıt” bölgesine taşınır. Üç doğrulanabilir veri noktası sırayla görünür:

- Fotoğraf
- Sayaç
- İmza

Hotspot sürekli pulse etmez. Amber line yalnız scroll progress ile ilerler. Son veri noktası phone frame'e FLIP yapar.

### Sahne 3 — Sector atlas / 210–370vh

Desktop:

- Sol: sektör listesi/numarası.
- Sağ: tek büyük photo + UI + terminology stage.
- İlk 5 sektör scroll veya keyboard selection ile featured.
- Terminoloji chip'leri FLIP ile yer değiştirir: `Klas/Bayrak → Part-145 → OEE → LOTO`.
- Yeni fotoğraf basit crossfade değil, blueprint mask yönü değişerek açılır.
- Kalan 6 sektör compact grid + “Tüm sektörleri gör”.

Mobile:

- 3 featured vertical card.
- Native select veya gerçek button/tab listesi.
- Tap ile state değişimi; swipe zorunluluğu/autoplay yok.

### Sahne 4 — One work order / 370–640vh

İmza WOW sahnesi, tek synthetic demo kaydı ile çalışır: `WO-DEMO-2041`.

| Progress | State | Nesne sürekliliği |
|---:|---|---|
| 0–18% | Arıza açılır | Field photo frame → work-order card FLIP |
| 18–36% | Yetkinlik bazlı atama | Technician chip queue'dan karta taşınır |
| 36–58% | Mobil checklist | Desktop card → phone frame; status ring checklist progress'e morph |
| 58–78% | Offline → sync | Kesik network line kullanıcı ilerledikçe birleşir |
| 78–100% | Kapanış/rapor | Amber status line → KPI trend path |

Desktop'ta maksimum 220–270vh pin kabul edilebilir; gerçek cihaz profiling gate'ine bağlıdır. Mobile'da pin kaldırılır, beş compact state card normal akışta görünür.

### Sahne 5 — AI with receipts / 640–740vh

“AI”yi dönen orb ile değil, kanıtla anlat:

- Solda sanitised manual PDF page.
- Soruyla birlikte kaynak paragraf maskeyle vurgulanır.
- Highlight line answer card'a path morph olur.
- Citation açık görünür: `MAN-DEMO-001 · §6.3 · s.142`.
- Retrieval progress kısa ve finite; autoplay orb yok.

### Sahne 6 — Trust boundary / 740–830vh

Tek bir şema:

`Tenant → Facility → Role`

Her sınır high-level ve evidence-backed. Sertifika yoksa rozet yok. Detay gerçek Security/DPA sayfasına gider. Claim yanında `Son doğrulama: YYYY-MM-DD` veya trust-center version gösterilebilir.

### Sahne 7 — Proof / 830–900vh

Proof önceliği:

1. Gerçek, izinli beta case study.
2. Doğrulanmış ürün kullanım metriği.
3. Veri henüz yoksa “Özel beta” + nasıl ölçtüğümüz metodolojisi.

Sahte logo/testimonial/metrik kesin yasak.

### Sahne 8 — Closing loop / 900–1000vh

Hero'daki amber çizgi tamamlanmış workflow line olarak geri gelir. Closing copy:

> Bakımın dili değişir.
> Kayıt tek yerde kalır.

Primary CTA: `Kendi senaryonla gör`
Secondary: `Ürünü incele`

## 6. Morphing method kataloğu

### 6.1 FLIP — geometrik süreklilik

Kullanım:

- hero/field frame → work-order card,
- technician chip → assignee slot,
- desktop card → phone frame,
- sector terminology chip'leri.

Kurallar:

- aynı DOM öğesi veya açık source/target eşlemesi,
- transform + opacity ağırlıklı,
- focus/DOM sırası görsel hareketten etkilenmez,
- coarse pointer/mobile'da daha kısa mesafe,
- reduced motion'da anlık state change.

### 6.2 SVG path morph — tek marka sinyali

Kullanım:

- amber signal → inspection frame,
- status ring → checklist progress,
- sync line → KPI trend,
- citation underline → answer connector.

Kurallar:

- path sayısı ve segmentleri normalize edilir,
- kritik metin SVG path içine çizilmez,
- stroke-dash/transform fallback'i vardır,
- tek viewport'ta bir ana path morph çalışır.

### 6.3 Mask/clip reveal — fotoğraf geçişi

Kullanım:

- blueprint çizgisinin fotoğrafı açması,
- sector switch'te yönlü image reveal,
- manual paragraph highlight.

Kurallar:

- büyük blur yerine mask/clip + transform,
- image baştan DOM'da ve accessible,
- fallback doğrudan görünür final state,
- mobile için ayrı crop/source.

### 6.4 View Transition API — route/state continuity

Kullanım:

- ana sector atlas'tan ilgili sector detail route'una geçiş,
- product overview'dan rol akışına geçiş,
- aynı work-order thumbnail'ın detail page'e taşınması.

Progressive enhancement olmalı; browser desteği yoksa normal navigation. Route geçişi içerik veya back button davranışını değiştirmemeli.

### 6.5 CSS scroll-driven animation — native progress

Basit reveal, line progress ve mask state'lerinde `animation-timeline: view()`/scroll timeline kullanılabilir. JS yalnız destek/fallback ve karmaşık orchestration için devreye girmeli.

### 6.6 GSAP kararı

GSAP tüm sitenin zorunlu runtime'ı olmamalı. Yalnız şu koşullarda self-hosted ve lazy chunk olarak değerlendir:

- normalized SVG path morph native çözümle güvenilir değilse,
- imza FLIP sahnesi browserlar arası ölçüm sorunları çıkarıyorsa,
- bundle/performance bütçesi korunuyorsa.

ScrollTrigger, Flip ve MorphSVG dışındaki plugin'leri yükleme. Smooth-scroll runtime'ı, Three.js ve WebGL baseline kapsam dışında.

## 7. Motion tokenları

| Token | Değer | Kullanım |
|---|---:|---|
| `--motion-instant` | 100 ms | State acknowledgment |
| `--motion-fast` | 180 ms | Button/chip/focus feedback |
| `--motion-base` | 280 ms | Mask/card transition |
| `--motion-slow` | 520 ms | Büyük frame transition |
| `--ease-enter` | `cubic-bezier(.2,.8,.2,1)` | Giriş |
| `--ease-exit` | `cubic-bezier(.4,0,1,1)` | Çıkış |
| `--ease-morph` | `cubic-bezier(.22,1,.36,1)` | FLIP/path |
| `--stagger-copy` | 70–90 ms | Maksimum 3 öğe |

Bir viewport'ta aynı anda en fazla:

- bir ambient motion,
- bir anlam taşıyan morph,
- bir feedback microinteraction.

Infinite animation: logo, spinner veya ambient dekor için bile default `0`. Yükleme varsa finite progress veya skeleton.

## 8. Mobile-first koreografi

Desktop'un küçültülmüş kopyası değil, ayrı kurgu:

- 40–48 px hero heading; en fazla dört satır.
- 16:10 desktop ve 4:5 mobile ayrı art-direction source.
- Pinned sahneler normal flow card'lara dönüşür.
- Parallax maksimum 8–12 px, tercihen kapalı.
- Tap ile state değişimi; hover-only bilgi yok.
- CTA/menu çakışmaz; sticky CTA yalnız ihtiyaç olduğunda görünür.
- 44 × 44 px touch contract; language button dahil.
- Orientation ve dynamic viewport (`svh/dvh`) testli.
- 320–360 px'te kopya/ID taşması ellipsis ile bilgi kaybetmez; wrap stratejisi olur.

## 9. Reduced-motion ve low-data eş tasarımı

`prefers-reduced-motion: reduce` altında:

- timeline/pin/scrub hiç kurulmaz,
- maskeler final state'te,
- product states normal akışta alt alta,
- parallax/zoom/cursor-follow/typewrite/autoplay kapalı,
- chart/path tam çizilmiş,
- route navigation normal ve anlık,
- gerekirse yalnız 100–160 ms opacity feedback.

Preference runtime'da değişirse aktif timeline'lar kapatılır ve statik state kurulur.

`Save-Data`/reduced-data yaklaşımı:

- alt-fold yüksek çözünürlüklü görseller kullanıcı yaklaşana kadar yüklenmez,
- product motion yerine poster frame,
- sector stage aktif + bir sonraki source'u preload eder,
- WebGL/canvas yok,
- video varsa autoplay yok ve poster zorunlu.

## 10. Product proof ve content stratejisi

### Sanitised demo dataset

Tek synthetic dataset tüm capture'larda tutarlı olmalı:

- Tenant: `Neryth Demo Operations`
- Facility: `Demo Plant Alpha`
- Work order: `WO-DEMO-2041`
- Asset: `PUMP-DEMO-014`
- Personalar: açıkça synthetic, gerçek çalışan/müşteriyle eşleşmeyen isimler
- Doküman: `MAN-DEMO-001`

Capture pipeline:

1. DEMO tenant seed.
2. Deterministic viewport/theme/language.
3. PII denylist + OCR.
4. Tenant/facility/user UUID, e-posta, token ve internal URL mask.
5. Human privacy review.
6. Version/provenance manifest.

### Copy ilkeleri

- Özellik değil sonuç + mekanizma: “Offline çalışır” yerine “Sinyal yokken checklist ve kanıt kaydı cihazda kalır; bağlantıda senkronlanır.”
- “AI powered” yerine citation örneği.
- “Enterprise grade” yerine doğrulanmış role/facility/tenant sınırı.
- “Yakında” sayfası değil, beta kapsamı ve tarihli next step.
- Her iddia proof class taşır: product, ops, legal, customer veya aspirational.

## 11. Görsel üretim planı

### P0 look-development

İlk turda 11 sektör değil, iki master frame:

1. Hero/field master — teknisyen + asset + kanıt cihazı.
2. Sector master — farklı sektörlere uyarlanabilir light/camera/material standardı.

Onaydan sonra P0 dört eksik sektör:

- Lojistik: cold-chain/depo/filo bakım.
- Tarım: sera pompası/sulama ekipmanı.
- Tesis: HVAC/chiller/asansör mekanik bağlamı.
- Genel: sektör-nötr teknisyen + asset + tablet.

### Stil bible

- 35 mm context, 85–100 mm detail.
- Deep petroleum ambient + restrained tungsten practical.
- Doğru PPE, doğru ekipman geometrisi, güvenli çalışma.
- Gerçek aşınma/yoğuşma/çizik; aşırı bokeh ve sis yok.
- Copy için desktop/mobile ayrı safe zone.
- No logo, no text, no watermark, no certification, no brand label.

### AI ile üretilmeyecekler

- founder/team portresi,
- müşteri testimonial/tesis kanıtı,
- ürün UI screenshot'ı,
- sertifika/uyumluluk belgesi,
- teknik security architecture iddiası.

### QA

- 200% zoom: el, kablo, vida, blade, rail, label artifact.
- Sektör uzmanı veya teknik owner kontrolü.
- Metadata strip + provenance/license record.
- AVIF/WebP/JPEG fallback.
- 480/768/1024/1500 responsive sizes.
- Mobile crop gerçek cihaz QA.

## 12. Performance bütçesi

| Kalem | Hard budget | İç hedef |
|---|---:|---:|
| LCP | ≤ 2.5 sn | ≤ 2.0–2.2 sn |
| INP | ≤ 200 ms | ≤ 150 ms |
| CLS | ≤ 0.10 | ≤ 0.05 |
| Initial HTML | ≤ 30 KB compressed | ≤ 15 KB |
| Initial CSS | ≤ 35 KB compressed | ≤ 25 KB |
| Initial JS | ≤ 50 KB compressed | ≤ 35 KB |
| Lazy motion chunk | ≤ 30 KB compressed | ≤ 20 KB |
| Font toplamı | ≤ 120 KB WOFF2 | ≤ 100 KB |
| LCP image | ≤ 120 KB | ≤ 90 KB |
| İlk viewport | ≤ 750 KB | ≤ 600 KB |
| Long task | 0 adet > 50 ms | p95 ≤ 30 ms |
| Third-party origin | ≤ 1 | 0 |

Runtime:

- scroll scheduler tek,
- offscreen timer/animation sıfır,
- `will-change` yalnız aktif transition süresince,
- aynı anda büyük blur layer maksimum bir,
- DOM ana sayfa hedefi ≤ 1,500 node.

## 13. No-leak mimarisi

Public artifact bir allowlist ürünüdür, repo klasörünün rastgele kopyası değil.

### Build-time gate

- Public manifest yalnız aktif HTML, hash'li CSS/JS, optimize image/font ve SEO dosyalarını içerir.
- `TODO|FIXME|placeholder|localhost|127.0.0.1|neryth.app|app.neryth.io|__activate_edit_mode|postMessage('*')` fail.
- High-entropy/secret scan.
- HTML comments strip.
- Source map, zip, backup, design source, editor/tweak bundle fail.
- External host allowlist; Google Fonts yok.
- Link/fragment/asset integrity.
- Image metadata + OCR privacy scan.
- Synthetic demo manifest doğrulaması.
- Legal/security claim ledger check.

### Runtime gate

- Same-origin form endpoint.
- Success yalnız 2xx sonrası.
- PII-redacted logging ve retention.
- CSP smoke test.
- Beklenmeyen fetch/XHR/beacon sıfır.
- Cookie/localStorage envanteri policy ile eşleşir.
- Production crawl hidden file/directory listing/old variant bulmaz.

## 14. Conversion stratejisi

### Primary CTA

`Kendi senaryonla gör` — 20 dakikalık demo, beklenen içerik açıkça yazılır:

- sektör/tesis bağlamı,
- tek gerçek bakım senaryosu,
- soru-cevap,
- satış baskısı olmayan next step.

### Form

İlk adım yalnız:

- iş e-postası,
- şirket/tesis,
- rol.

İkinci adım:

- sektör,
- en acil bakım problemi,
- uygun zaman.

Form backend'i hazır değilse iki adımlı form görünmez; doğrulanmış takvim veya `mailto:sales@neryth.com` fallback'i gösterilir. Kullanıcıya başarı yalanı söylenmez.

### Ölçüm

PII'siz first-party eventler:

- `hero_demo_click`
- `product_story_complete`
- `sector_select`
- `trust_open`
- `lead_submit_success`
- `lead_submit_error`

Form alan değerleri analytics'e gönderilmez. A/B test, yeterli trafik ve tek hipotez olmadan yapılmaz.

## 15. Başarı ölçütleri

### 5 saniye testi

Kullanıcı şunları söyleyebilmeli:

1. Neryth bakım/CMMS ürünüdür.
2. Birden fazla sektöre facility bazında uyum sağlar.
3. Saha kaydını iş emrinden rapora taşır.
4. Bir sonraki adım demo veya ürün turudur.

### Tasarım

- Aynı layout art arda en fazla iki kez.
- Her ana motion bir state değişimine bağlı.
- En az bir nesne 3+ role kimliğini koruyarak morph eder.
- Gerçek/sanitised product proof ilk sayfa yarısında.
- Placeholder, fake logo, fake metrik yok.

### Mobile/a11y

- 360 px'te yatay scroll yok.
- Autoplay yok.
- Tüm kritik kontrol 44 × 44 px.
- Keyboard/focus/screen-reader akışı tam.
- Reduced-motion state'inde bilgi eşdeğer.

### Teknik

- Production CSP ile console error yok.
- No-JS halinde nav/footer/core copy erişilebilir.
- Lighthouse mobile performance ≥ 90, accessibility 100.
- Public artifact allowlist/leak scan temiz.

## 16. Son karar

V6'yı “biraz daha blur, biraz daha parallax” ile modernize etmek yanlış yatırım olur. Güçlü olan estetik çekirdeği tutup hareketi ürünün veri zincirine bağlamak gerekiyor. Neryth'in gerçek WOW fırsatı 3D bir dünya veya sonsuz scroll şovu değil; **aynı bakım kaydının sektör, cihaz ve rol değiştirirken kimliğini kaybetmediğini görünür kılmak.**

Bu tasarım hem premium görünür, hem ürünü açıklar, hem mobile/reduced-motion altında bozulmaz, hem de doğrulanmamış proof'a ihtiyaç duymaz. Gösterişli ama dürüst; güzel ama işlevi olan taraf tam burası.
