# Neryth Landing Page V6 — Browser, UI/UX ve Release Audit

**Tarih:** 2026-07-14
**Kaynak arşiv:** `/Users/kaantufan/Downloads/neryth landing page v6.zip`
**SHA-256:** `1189a093535853f22464326c7a1450e3ad35583b3c859662f001b3bbb7edbabd`
**İncelenen kopya:** `/tmp/neryth-landing-v6/v6`
**Branch:** `codex/landing-page`
**Karar:** **HOLD — görsel temel değerli, mevcut paket public release için güvenli veya tamamlanmış değil.**

## 1. Sonuç

V6'nın tasarım yönü doğru bir çekirdeğe sahip: sıcak kâğıt yüzey, amber–petrol paleti, büyük editoryal tipografi, endüstriyel yakın planlar ve “Bakımın dili sektörden sektöre değişir. Platform da öyle.” tezi Neryth'i sıradan SaaS estetiğinden ayırıyor. 360 px genişlikte ana layout yatay taşmıyor, reduced-motion desteğinin temel davranışı çalışıyor ve sayfalar semantik `main`, `nav`, H1 yapısını büyük ölçüde koruyor.

Fakat launch kararı görsel beğeniden değil güven zincirinden geçer. Bu pakette demo ve newsletter formları veri göndermeden başarı gösteriyor; WhatsApp numarası sahte; dört sektör görseli ve iki kurucu portresi placeholder; public kaynakta hukuk TODO'ları ve edit-mode protokolü var; hukuki sayfalar TR seçiliyken İngilizce; mobil menü modal/focus sözleşmesini karşılamıyor; CSP mevcut production konfigürasyonu ile uyumsuz. Bunlar küçük polish işleri değil, doğrudan yayın engeli.

Öneri: V6'yı dosya dosya cilalamak yerine marka çekirdeğini koruyup bilgi mimarisi, kanıt katmanı, motion sistemi ve public build zincirini yeniden kurmak. Yeni yaratıcı yön **“Living Maintenance Blueprint / Field Signal”**: tek bir arıza sinyalinin iş emrine, atamaya, saha kanıtına ve yönetsel karara dönüşmesini aynı görsel nesnelerin kimliğini koruduğu scroll anlatısıyla göstermek.

## 2. İnceleme kapsamı ve yöntem

### Paket güvenliği ve envanter

- Arşiv `zipinfo` ile açılmadan kontrol edildi; path traversal veya symlink görülmedi.
- 36 dosya, 1,368,736 byte açılmış toplam boyut; 12 HTML sayfa, 4 CSS, 4 JS ve görsel asset seti bulundu.
- `.env`, private key, source map, log veya backup dosyası bulunmadı.
- Basit secret imza taramasında gerçek API key/token/password bulunmadı.
- 14 JPEG'in metadata alanlarında EXIF/GPS/author bilgisi bulunmadı.

### Gerçek tarayıcı kapsamı

Her sayfa Chromium ile aşağıdaki dört viewport'ta render edildi:

| Profil | Viewport |
|---|---:|
| Desktop | 1440 × 900 |
| Tablet | 768 × 1024 |
| Mobile | 390 × 844 |
| Small mobile | 360 × 800 |

Toplam **48 route/viewport vakası** çalıştırıldı. Ana sayfa kullanıcı gibi kademeli scroll edilerek reveal/lazy-load davranışı; solutions ve contact mobil akışları; menü aç/kapat; reduced-motion; JavaScript kapalı progressive-enhancement durumu ayrıca incelendi.

### Otomatik ölçümler

- Mobile Lighthouse lab koşusu
- DOM yatay taşma ve element bounds kontrolü
- 44 px touch-target taraması
- Console ve network hata takibi
- Kaynak seviyesinde CSP, form, motion, `postMessage`, link ve placeholder taraması

Bu çalışma local lab incelemesidir. Production RUM verisi, gerçek müşteri dönüşümü ve hukuk onayı ölçülmedi; release öncesi ayrıca doğrulanmalıdır.

## 3. Skor kartı

| Alan | Skor | Gerekçe |
|---|---:|---|
| Marka karakteri | 8/10 | Warm industrial editorial yön güçlü ve ayırt edici |
| Görsel hiyerarşi | 7/10 | Hero güçlü; uzun sayfalarda tekrar ve CTA gürültüsü artıyor |
| Ürün kanıtı | 4/10 | Scripted mock UI var; gerçek/sanitised ürün capture ve sonuç yok |
| Conversion | 2/10 | Formlar sahte başarı veriyor; pricing ve resources dead-end |
| Mobile layout | 6/10 | Yatay overflow yok; fakat ilk viewport yoğun, uzun tekrar ve focus sorunları var |
| Accessibility | 5/10 | Semantik temel ve reduced motion iyi; contrast, drawer, carousel, focus eksik |
| Performance | 6/10 | TBT/CLS çok iyi; LCP 3.7 sn ve render-blocking font/CSS zinciri zayıf |
| SEO/paylaşılabilirlik | 4/10 | Temel title/description var; canonical/OG/schema/favicon pakette eksik |
| Güven/no-leak | 2/10 | Secret yok; fakat TODO, fake data, placeholder ve public edit protokolü var |
| Release readiness | 3/10 | P0 blocker'lar kapanmadan yayınlanmamalı |

## 4. Route envanteri ve gözlem

| Route | Amaç | Ana bulgu | Durum |
|---|---|---|---|
| `index.html` | Ana landing | Hero güçlü; gerçek proof yok, carousel kendi kendine ilerliyor | Redesign |
| `urun.html` | Ürün | Modül kapsamı iyi; “yedi/sekiz modül” copy çelişkisi, generic mock UI | Redesign |
| `cozumler.html` | 11 sektör | Ürün ayrıştırıcısını gösteriyor; 11 uzun blok çok tekrarlı | Redesign |
| `fiyatlandirma.html` | Beta/fiyat | Fiyat uydurmaması dürüst; karar yolu ve paket kapsamı eksik | Rework |
| `kaynaklar.html` | İçerik/SEO | Yapı hazır; içerik çoğunlukla “yakında” ve conversion katkısı düşük | Rework |
| `hakkimizda.html` | Marka/güven | Hikâye samimi; kurucu portreleri placeholder | Blocked |
| `iletisim.html` | Demo talebi | Form ağ isteği yapmadan success; fake WhatsApp; takvim açılmıyor | Blocked |
| `guvenlik.html` | Trust center | İyi niyetli; doğrulanmamış kontrol ifadeleri ve public TODO var | Counsel/ops gate |
| `kvkk.html` | Gizlilik | Kapsam düşünülmüş; TR seçiliyken İngilizce, hukuki TODO var | Counsel gate |
| `cerez-politikasi.html` | Cookie | Tracker iddiası net; gerçek cookie/font davranışı doğrulanmalı | Counsel/tech gate |
| `kullanim-kosullari.html` | Terms | Beta durumu ele alınmış; forum/liability/SLA TODO'ları var | Counsel gate |
| `dpa.html` | DPA | Annex yapısı var; SCC/precedence/certification TODO'ları var | Counsel gate |

Tüm 12 sayfa 200 döndü ve 360 px'te document-level yatay overflow üretmedi. Büyük aurora/dekor elemanları viewport dışına taşıyor, fakat body overflow kuralı ile gizleniyor; bunlar gerçek içerik sızıntısı değil, yine de mobil GPU maliyeti açısından azaltılmalı.

## 5. P0 — Yayın engelleyiciler

### 5.1 Sahte conversion davranışı

`iletisim.html` içindeki demo formu `action`/gerçek API olmadan submit'i intercept ediyor ve başarı mesajı gösteriyor. Boş zorunlu alanlarda dahi bu davranış tarayıcıda doğrulandı. `assets/js/v6.js` içindeki newsletter aynı şekilde yalnız UI state değiştiriyor.

Bu davranış:

- lead kaybeder,
- kullanıcıya yanlış kayıt algısı verir,
- analytics verisini kirletir,
- support ve KVKK yükümlülüğü doğurur.

Release kuralı: gerçek endpoint + server validation + rate limit + açık consent + loading/error/retry tamamlanana kadar bu formlar yayınlanmamalı. Geçici çözüm dürüst, doğrulanmış `mailto:` veya takvim linkidir; sahte success değildir.

### 5.2 Fake/placeholder içerik

- WhatsApp URL'si `905555555555` numarasına gidiyor.
- Dört sektör görseli literal atmosfer/frame placeholder'ı: `genel.jpg`, `lojistik.jpg`, `tarim.jpg`, `tesis.jpg`.
- İki founder asset'i placeholder SVG.
- Birçok JPEG'in sağ altına gömülü dört uçlu yıldız/watermark benzeri işaret var; provenance doğrulanmadan kullanılmamalı.
- Mock product URL'leri `app.neryth.io`; gerçek ürün alanı `app.neryth.com` ile çelişiyor.
- Header'daki “Giriş” linki login yerine contact sayfasına gidiyor.

### 5.3 Public kaynakta internal not ve edit protokolü

Hukuk/güvenlik HTML'lerinde toplam 10 public TODO bulundu. `v6.js` içinde production'da işi olmayan tweak paneli, `__edit_mode_*` message handler'ları ve origin doğrulamadan `postMessage('*')` bulunuyor.

Doğrudan credential sızıntısı görülmedi; buna rağmen public kaynak leak-free değildir. Public bundle'da yalnız runtime için gereken kod kalmalı.

### 5.4 Hukuk ve güvenlik doğruluğu

Hukuk sayfaları `lang="tr"` ve TR seçimi altında İngilizce içerik sunuyor. `Neryth Yazılım A.Ş.`, cookie isimleri, subprocessor listesi, güvenlik kontrolü ve sertifikasyon ifadeleri operasyon/hukuk kanıtı olmadan doğrulanamaz.

Her public trust claim için aşağıdaki kayıt zorunlu olmalı:

- claim owner,
- kanıt kaynağı,
- son doğrulama tarihi,
- review periyodu,
- yayın dili/hukuk onayı.

### 5.5 Production CSP uyumsuzluğu

Mevcut `Caddyfile` landing CSP'si `script-src 'self'` ve `font-src 'self'` kullanıyor. ZIP:

- inline script blokları çalıştırıyor,
- Google Fonts'a bağlanıyor,
- harici font CSS'i bekliyor.

Dosyalar olduğu gibi `landing_page/` altına kopyalanırsa bazı davranışlar ve fontlar production'da bloklanır. Çözüm Caddy'yi gevşetmek değil; inline runtime'ı harici self-hosted modüllere taşımak, fontları self-host etmek ve public dış host allowlist'ini minimumda tutmaktır.

### 5.6 Public-root allowlist sorunu

`Dockerfile.frontend` mevcut `landing_page/` klasörünün tamamını `/srv/landing/` altına kopyalıyor. Klasörde aktif sayfanın yanında eski cinematic/premium varyantlar, install script'i, React runtime'ları, Three/Lenis/GSAP vendor dosyaları ve tarihsel asset setleri var. Caddy exact path'i servis ettiği için bunlar isimleri bilindiğinde public olabilir.

No-leak çözümü infra dosyasını değiştirmeden yapılabilir:

1. `landing_page/` yalnız yayın artifact'lerini içeren allowlist klasörü olur.
2. Kaynak template/build araçları `scripts/landing/` altında tutulur.
3. Eski varyantlar, açık kullanıcı onayıyla public root dışına taşınır veya silinir.
4. CI, public manifest dışındaki dosyada build'i düşürür.

## 6. Accessibility ve etkileşim

### Olumlu temel

- Ana sayfalarda semantik `nav`, `main`, `footer` ve tek H1 var.
- Form label'ları ve çoğu image alt metni mevcut.
- Global `prefers-reduced-motion` kuralı reveal öğelerini görünür final state'e getiriyor.
- Reduced-motion browser testinde çalışan animation kalmadı.

### Kritik eksikler

1. Mobil drawer açıldığında focus içine taşınmıyor, trap edilmiyor, arka plan inert olmuyor, body scroll kilitlenmiyor ve `Escape` kapatmıyor.
2. Focus görünümü input/button seviyesinde tutarlı değil; outline kaldırılan alanlar var.
3. Footer heading sırası H1/H2'den H5'e atlıyor.
4. Skip link yok.
5. Carousel/tab yapısında `aria-controls`, `tabpanel`, roving tabindex ve arrow/Home/End keyboard davranışı tamamlanmamış.
6. Carousel auto-advance ediyor; görünür kalıcı pause kontrolü yok.
7. Başarı/hata güncellemeleri güvenilir live-region sözleşmesine sahip değil.
8. Mobil 360 taramasında marketing sayfalarında yaklaşık 19–30, legal sayfalarda 27–44 adet 44 px altı touch target bulundu.
9. Amber CTA üzerinde açık metin yaklaşık 3.99:1; küçük `ink-45` metinler yaklaşık 2.85:1. İkisi de ilgili AA kullanımını kaçırıyor.

Hedef: WCAG 2.2 AA; kritik kontrol alanı en az 44 × 44 CSS px; tüm keyboard akışları görünür focus ile tamamlanmalı.

## 7. Mobile değerlendirmesi

Mobil layout kırılmıyor; bu önemli bir artı. Fakat desktop anlatı mobilde yalnız stack edilince karar maliyeti yükseliyor:

- header ve hero aynı CTA'yı tekrar ediyor,
- gerçek ürün kanıtı fold'un çok altında kalıyor,
- 11 sektör blok halinde uzun bir scroll tüneline dönüşüyor,
- desktop parallax/reveal sayısı mobilde gereksiz hareket üretiyor,
- drawer focus problemi keyboard/switch kullanıcılarını kilitliyor.

Yeni mobil sözleşme:

- hero başlık + tek CTA + tek güçlü 4:5 frame,
- pin/scrub yerine 240–320 ms state transition,
- “Arıza → Atama → Kanıt” üç adımlı compact story,
- 3 featured sektör + erişilebilir tüm sektörler listesi,
- autoplay ve hover-only bilgi yok,
- sticky CTA yalnız ana CTA viewport dışına çıktıktan sonra,
- desktop crop'u ortadan kesmek yerine ayrı mobile art direction.

## 8. Motion değerlendirmesi

Mevcut motion dili opacity/translate reveal, aurora blur, parallax, auto carousel ve hover path değişiminden oluşuyor. Efektlerin çoğu tek başına düzgün; fakat ürün anlatısında birbirine bağlanmıyor. Sonuç “çok hareketli” fakat “ürünün nasıl çalıştığını hatırlatan” bir deneyim değil.

Yeni motion ilkeleri:

1. Her hareket bir bakım state değişimini anlatmalı.
2. Aynı nesne kimliğini korumalı: fotoğraf frame'i work-order card'a, status çizgisi KPI trendine dönüşmeli.
3. Scroll yalnız progress kontrolü; içerik görünürlüğünün ön koşulu olmamalı.
4. Autoplay default kapalı.
5. Mobilde pin yok veya tek kısa sahneyle sınırlı.
6. Reduced-motion yalnız “animasyonu azaltmak” değil, aynı bilgiyi statik state'lerle sunmak olmalı.
7. Canvas/WebGL kritik metin ve baseline navigasyon için kullanılmamalı.

Teknik yaklaşım için native CSS scroll-driven animations ve View Transition API progressive enhancement olarak uygundur; karmaşık eşlenmiş SVG/FLIP sahnesi gerekiyorsa küçük, self-hosted bir motion runtime değerlendirilebilir. MDN bu API'leri state/page geçişleri ve scroll timeline'ları için tanımlar; desteklenmeyen tarayıcılarda statik fallback şarttır: [View Transition API](https://developer.mozilla.org/en-US/docs/Web/API/View_Transition_API), [CSS scroll-driven animations](https://developer.mozilla.org/en-US/docs/Web/CSS/Guides/Scroll-driven_animations). GSAP seçilirse yalnız imza sahneleri için [Flip](https://gsap.com/docs/v3/Plugins/Flip/), [MorphSVG](https://gsap.com/docs/v3/Plugins/MorphSVGPlugin/) ve [ScrollTrigger](https://gsap.com/docs/v3/Plugins/ScrollTrigger/) kullanılmalı; tüm sayfayı runtime'a bağlamak gereksizdir.

## 9. Performance ve SEO

### Lighthouse mobile lab

| Metrik | Sonuç | Yorum |
|---|---:|---|
| Performance | 82 | Hedef 90+ |
| Accessibility | 95 | Otomatik skor manuel focus/auto-motion sorunlarını yakalamıyor |
| Best Practices | 96 | Favicon 404 ve CSP/runtime konuları ayrıca ele alınmalı |
| SEO | 100 | Dar Lighthouse kontrolüdür; gerçek teknik SEO eksikleri var |
| FCP | 3.5 sn | Yavaş |
| LCP | 3.7 sn | 2.5 sn hedefinin üstünde |
| TBT | 0 ms | Çok iyi |
| CLS | ~0 | Çok iyi |

Ana nedenler:

- Google Fonts CSS ve altı WOFF2 yaklaşık 206 KB,
- beş font family talebi; ikisi tweak paneline ait,
- render-blocking `v6.css` ve `widgets.css`,
- hero için responsive source/modern format yok,
- büyük fixed blur katmanları GPU maliyeti yaratabilir.

Animasyonda `transform` ve `opacity` dışındaki layout/paint-heavy property'ler dikkatle sınırlandırılmalı; web.dev aynı gerekçeyle bu property'leri tercih ediyor: [Animations and performance](https://web.dev/articles/animations-and-performance).

SEO/share eksikleri:

- canonical,
- `hreflang`,
- Open Graph/Twitter metadata,
- favicon paketi,
- Organization/SoftwareApplication/FAQ JSON-LD,
- robots/sitemap/manifest,
- gerçek içerik ve case study derinliği.

## 10. Competitor ve strateji karşılaştırması

[UpKeep](https://upkeep.com/), [Fiix](https://fiixsoftware.com/) ve [Limble](https://limble.com/) ana sayfalarında ürün UI'sını, ölçülebilir sonucu, müşteri/logos proof'unu ve net demo yolunu erken gösteriyor. Neryth'in farkı onların görsel dilini kopyalamak olmamalı; **11 sektör + facility bazlı dil + saha kanıtı** avantajını aynı proof disiplinine bağlamalı.

Fırsat:

- Rakiplerin “özellik duvarı” yaklaşımı yerine tek work-order yolculuğu,
- generic mavi SaaS yerine warm industrial editorial karakter,
- gerçek sanitised Neryth capture'ları,
- “AI cevap verir” yerine kaynak paragrafı gösteren RAG kanıtı,
- sertifika rozeti uydurmak yerine kanıt tarihi olan trust center.

## 11. Görsel asset kararı

### Korunabilecek yön

- petroleum blue + tungsten amber ışık,
- endüstriyel makro detay,
- geniş negatif alan,
- gerçek materyal kusuru,
- desktop ve mobile için ayrı crop.

### Yeniden üretilmesi/değiştirilmesi gerekenler

| Öncelik | Asset | Karar |
|---|---|---|
| P0 | `genel.jpg` | Sektör-nötr gerçek teknisyen + asset + tablet sahnesi üret |
| P0 | `lojistik.jpg` | Soğuk zincir/depo/filo bakım sahnesi üret |
| P0 | `tarim.jpg` | Sera sulama pompası veya tarım ekipmanı bakım sahnesi üret |
| P0 | `tesis.jpg` | HVAC/chiller/asansör bakım bağlamı üret |
| P0 | Founder SVG'ler | AI kullanma; gerçek çekim veya doğrulanmış portre gerekir |
| P1 | Hero master | Teknik olarak tutarlı, text/logo/watermark içermeyen master frame |
| P1 | Field evidence | PPE doğru, QR/fotoğraf/sayaç bağlamlı sahne |
| P1 | Water/Energy | Sektör bağlamını daha net ve fiziksel olarak doğru göster |
| P2 | Closing frame | Hero ile aynı dünyanın devamı; ayrı rastgele sinematik frame değil |

AI görseller ürün screenshot'ı, testimonial portresi, müşteri tesisi kanıtı veya sertifika yerine kullanılmamalı. Her üretilen görsel 200% artifact kontrolü, PPE/equipment QA, metadata strip, provenance kaydı ve AVIF/WebP encode sonrası yayına alınmalı.

## 12. Release öncelikleri

### P0 — Güvenli temel

- Fake form/newsletter/WhatsApp davranışını kaldır veya gerçek endpoint'e bağla.
- Public TODO, placeholder, edit mode ve wildcard message kodunu temizle.
- Legal/security claim ledger ve counsel/ops onayı olmadan ilgili sayfaları yayınlama.
- CSP uyumlu self-hosted script/font yapısı kur.
- Public-root allowlist ve no-leak scanner ekle.
- Drawer, contrast, focus, heading, touch target ve auto-motion sorunlarını kapat.

### P1 — Conversion ve ürün kanıtı

- Ana sayfayı tek work-order proof story etrafında yeniden kur.
- Gerçek sanitised ürün ekranları ekle.
- Sector configurator ile 11 tekrar bloğunu sıkıştır.
- Beta/pricing kapsamını ve sonraki adımı dürüstçe tanımla.
- Gerçek lead capture veya doğrulanmış takvim akışı kur.

### P2 — Signature WOW

- Hero frame → field evidence → work-order → KPI zincirini FLIP/mask/path morph ile bağla.
- Mobile ve reduced-motion için ayrı koreografi geliştir.
- Görsel üretim setini style bible ile tamamla.

### P3 — Growth

- Case study ve evaluator içerikleri,
- PII'siz first-party funnel analytics,
- A/B test yalnız gerçek trafik eşiğinden sonra,
- RUM ile LCP/INP/CLS p75 takibi.

## 13. Release kabul kriterleri

- Public build secret/TODO/FIXME/placeholder/internal host/source-map taramasında temiz.
- Public manifest dışında dosya yok.
- Fake başarı state'i, fake phone veya doğrulanmamış trust claim yok.
- 390, 430, 768, 1024, 1440 ve 1920 px'te yatay scroll yok.
- Keyboard-only ve screen-reader smoke temiz; drawer focus trap/return/Escape çalışıyor.
- Reduced-motion altında pin/parallax/autoplay yok; bilgi kaybı yok.
- Mobile Lighthouse performance ≥ 90, accessibility 100, best-practices ≥ 95, SEO ≥ 95.
- Lab LCP ≤ 2.5 sn; CLS ≤ 0.05; ana interaction'da 50 ms üzeri long task yok.
- İlk viewport transferi ≤ 750 KB; self-hosted font toplamı ≤ 120 KB WOFF2.
- Form başarı state'i yalnız gerçek 2xx sonrası; validation, error, retry ve rate limit testli.
- Product capture'larda yalnız DEMO tenant verisi; OCR ve manuel privacy review temiz.
- Her legal/security claim'in owner, evidence ve verified-at kaydı var.

## 14. Kanıt dosyaları

- UX Council: `reports/conductor/ux/landing-page-v6-redesign/DECISION.md`
- Motion ve image audit: `docs/reports/V76_LANDING_MOTION_VISUAL_AUDIT.md`
- Teknik audit: `docs/reports/V76_LANDING_TECHNICAL_AUDIT.md`
- Browser screenshot/test çıktıları: `output/playwright/landing-v6-audit/`

`reports/conductor/` ve `output/` git-ignore kapsamındadır; kalıcı kaynak olarak bu rapor ve `docs/reports/` altındaki companion raporlar kullanılmalıdır.
