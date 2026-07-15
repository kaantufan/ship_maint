# Neryth V7.6 Landing — Motion, Visual & Art-Direction Audit

**Tarih:** 2026-07-14
**İncelenen paket:** `/Users/kaantufan/Downloads/neryth landing page v6.zip` → `/tmp/neryth-landing-v6/v6`
**Kapsam:** `index.html`, `urun.html`, `cozumler.html`, `assets/css/v6.css`, `widgets.css`, `tour.css`, `assets/js/v6.js`, `widgets.js`, `tour.js`, ana JPG/SVG varlıkları
**Yöntem:** kaynak kod incelemesi, 14 ana JPG'nin tek tek orijinal çözünürlükte görsel incelemesi, 1440×1000 ve 390×844 gerçek tarayıcı kontrolü, public-source/no-leak taraması ve güncel resmi kaynak araştırması
**Bu doküman uygulama yapmaz; tasarım kararı, storyboard ve üretim planıdır.**

---

## 1. Yönetici özeti

V6 kötü değil; aksine tipografi, sıcak kâğıt paleti ve amber–petrol sinematografisi sayesinde sıradan B2B SaaS sayfalarının çoğundan daha karakterli. Masaüstü hero güçlü, mobil hiyerarşi temiz ve “11 sektör, tek platform” fikri anlaşılır.

Fakat mevcut sürümün WOW etkisi **anlık bir görsel izlenim** olarak kalıyor. Sayfa ilerledikçe anlatı; reveal, hafif parallax, uzun sektör listesi ve kendi kendine dönen mockup'lara dönüşüyor. Hareketler güzel ama birbirleriyle aynı hikâyeyi anlatmıyor. “Image morph” diye adlandırılan geçişler gerçek biçim dönüşümü değil; iki katman arasında scale/blur/crossfade. Ürün turu ise yedi kez tekrarlanan sağ-sol blok düzeniyle yoruluyor.

### Net karar

- **Mevcut estetik yön korunmalı:** sıcak editoryal zemin + endüstriyel sinema + teknik mono mikro-tipografi Neryth'e uyuyor.
- **Sayfa sıfırdan yeniden koreograflanmalı:** tek bir iş emrinin “arıza → atama → saha → kanıt → rapor” yolculuğu, tüm sayfanın hareket omurgası olmalı.
- **WOW, WebGL kalabalığından değil süreklilikten gelmeli:** aynı amber “iş sinyali” hero'dan CTA'ya kadar şekil değiştirerek devam etmeli; aynı UI öğeleri FLIP ile sahneler arasında hareket etmeli.
- **Gerçek ürün kanıtı artırılmalı:** sentetik mockup'lar tek başına güven kurmuyor. Gerçek üründen, demo tenant ile hazırlanmış ve sanitize edilmiş ekranlar esas malzeme olmalı.
- **Görsel set prod-ready değil:** dört sektör dosyası placeholder; diğerlerinde tekrarlanan yıldız işareti, yapay etiketler ve güçlü generative/CG hissi var.
- **No-leak gate zorunlu:** hard secret bulunmadı ve JPG metadata temiz; buna rağmen public HTML içinde internal TODO/legal notları, founder placeholder'ları ve prod'a ait olmaması gereken tweak/edit protokolü bulunuyor.

### Tasarım skoru

**Genel: 7.3 / 10 — güçlü temel, henüz premium launch experience değil**

| Boyut | Skor | Kısa değerlendirme |
|---|---:|---|
| Felsefe uyumu | 7.8 | “Sıcak editoryal + endüstriyel” yön tutarlı; motion bu fikri henüz taşımıyor. |
| Görsel hiyerarşi | 8.1 | Hero ve section başlıkları güçlü; uzun listeler ve tekrar eden tur blokları ritmi düşürüyor. |
| Craft | 7.1 | İyi tipografi ve spacing; placeholder, baked-in işaretler ve sentetik küçük detaylar kaliteyi aşağı çekiyor. |
| İşlev | 6.9 | Mesaj anlaşılır; autoplay, sahte newsletter onayı ve “Giriş”in iletişime gitmesi güveni zedeliyor. |
| Özgünlük | 6.4 | Renk dünyası ayırt edici; kullanılan reveal/parallax/mockup kalıpları artık yaygın. |
| Motion craft | 5.8 | Reduced-motion temeli var; gerçek scroll choreography, state continuity ve kullanıcı kontrolü yok. |

---

## 2. Mevcut sistemin güçlü tarafları

### 2.1 Marka ve tema

- `#FBF8F1` sıcak kâğıt, `#1C1914` mürekkep ve `#B26B12` amber birlikteliği endüstriyel ürün için doğru: soğuk “SaaS moru” klişesine düşmüyor.
- Petrol teal (`#0E6E89`) ikincil renk olarak bakım, enerji ve saha hissini iyi dengeliyor.
- Bricolage Grotesque + Hanken Grotesk + JetBrains Mono kombinasyonu editorial/technical hibriti kuruyor.
- Keskin köşe ve hairline yaklaşımı “iş aracı” ciddiyetini koruyor; aşırı yuvarlak, oyuncak UI görünümü yok.
- Türkçe ana cümle güçlü ve hatırlanabilir: “Bakımın dili sektörden sektöre değişir. Platform da öyle.”

### 2.2 Masaüstü kompozisyon

- Hero'da büyük başlık, alt açıklama ve sağ CTA dengesi başarılı.
- Alacakaranlık liman görseli ile sıcak açık hero arasında güçlü bir “kâğıttan sahaya” kesme var.
- Sektör dizininde numara, ad, mikro metadata ve ok hiyerarşisi okunaklı.
- “Canlı panel” bölümü sadece pazarlama cümlesi yerine ürün davranışı göstermeye çalışıyor; niyet doğru.

### 2.3 Mobil temel

- 390×844 kontrolde başlık doğal şekilde 4 satıra kırılıyor; vurgu satırı net kalıyor.
- CTA'lar 48 px sınıfında ve dokunma alanları yeterli.
- Sektör satırlarında ikincil metadata'nın gizlenmesi, dar ekranda doğru sadeleştirme.
- Horizontal scroll-jacking yok; kullanıcı standart dikey scroll davranışını koruyor.

### 2.4 Erişilebilir hareket için atılmış doğru adımlar

- CSS'te global `prefers-reduced-motion` kuralı var.
- Parallax ve hero morph, ilk yüklemede reduced-motion kontrolü yapıyor.
- `data-anim="off"` ile animasyonları kapatabilen bir iç mekanizma var.
- Transform/opacity ağırlıklı hareket tercih edilmiş; layout değiştiren ağır animasyonlar sınırlı.

---

## 3. Kritik sorunlar — önem sırasıyla

### P0 — Prod'a çıkmadan çözülmeli

#### P0.1 Dört sektör görseli gerçek içerik değil

`genel.jpg`, `lojistik.jpg`, `tarim.jpg`, `tesis.jpg` koyu “ATMOSFERİK · FRAME 001” placeholder kartları. Bunlar çözümler sayfasında büyük görsel olarak kullanılırsa sayfa bitmemiş görünür. Bu, yalnız estetik değil güven sorunudur.

#### P0.2 Public kaynak internal TODO ve hukuki belirsizlik sızdırıyor

Public HTML yorumlarında prod ziyaretçisinin görmemesi gereken notlar var:

- `guvenlik.html:133`
- `kullanim-kosullari.html:123,131,152`
- `cerez-politikasi.html:88,94`
- `kvkk.html:129`
- `dpa.html:139,174,205`

Hard secret yok; ancak “counsel confirm”, “first pen test”, “cookie names verify” gibi notlar şirketin tamamlanmamış kontrol noktalarını açık ediyor. Build pipeline HTML yorumlarını temizlemeli ve hukuki metinler yayın öncesi insan onayından geçmeli.

#### P0.3 Prod dışı tweak/edit protokolü kaldırılmalı

`v6.js` her sayfaya bir tweak panel ekliyor; `window.postMessage` mesajlarını origin doğrulamadan dinliyor ve `window.parent.postMessage(..., '*')` kullanıyor. Bu panel görünür olmasa bile prod bundle'da tasarım eksperimenti ve host protokolü taşımak gereksiz saldırı yüzeyi ve internal implementation leak'tir.

#### P0.4 Newsletter gerçekte gönderilmediği halde “Alındı ✓” diyor

Footer formu backend'e gitmiyor; submit yalnızca düğme metnini değiştiriyor. Bu, kullanıcı verisi leak etmiyor ama yanlış güven sinyali üretiyor. Ya gerçek, consent-aware bir endpoint'e bağlanmalı ya da form kaldırılmalı.

### P1 — Premium redesign'in ana işi

#### P1.1 Motion, anlatıyı taşımıyor

Şu an hareket envanteri:

- Section reveal: `translateY(24px) + opacity`
- Foto bandı: scroll'a bağlı `translateY`
- Hero: iki SMIL blob morph + CSS drift
- Buton: ok path uzatma
- Showcase: blur/scale crossfade
- Dashboard: 3.6 saniyelik autoplay crossfade
- Tour: görünce başlayan satır/kart animasyonları

Bunlar ayrı ayrı temiz; birlikte tek bir neden-sonuç zinciri kurmuyor. Kullanıcı hareketi “bakım operasyonunun ilerlemesi” olarak değil, “sayfada efektler var” olarak okuyor.

#### P1.2 “Morph” çoğunlukla morph değil

- Showcase katmanları DOM biçimini paylaşmıyor; blur + scale + opacity ile değişiyor.
- Buton ikonu gerçek path değişimi yapıyor ama etkisi mikro ve sayfanın ana fikrine bağlanmıyor.
- Hero blob'ları biçim değiştiriyor fakat ürün veya bakım süreci ile semantik ilişkisi yok.

Gerçek morphing; aynı varlığın kimliğini koruyarak başka bir role geçmesiyle anlam kazanır. Örneğin iş emri kartındaki amber durum çizgisi, checklist progress'e; oradan KPI chart çizgisine dönüşmeli.

#### P1.3 Autoplay kullanıcı kontrolünü geçersiz kılıyor

- Showcase 7.8 saniyede sekme değiştiriyor.
- Dashboard 3.6 saniyede sahne değiştiriyor.
- Desktop hover autoplay'i durduruyor; touch/mobile için eşdeğer pause kontrolü yok.
- Kullanıcı okumayı bitirmeden sahne değişebilir; ekran görüntüsünde iki narrative state'in üst üste göründüğü geçiş anı yakalandı.

Motion scroll progress veya açık next/previous kontrolüne bağlanmalı. Autoplay kullanılacaksa pause, progress, keyboard ve visibility-state yönetimi zorunlu.

#### P1.4 Ürün turu çok uzun ve aynı ritmi tekrar ediyor

Yedi modülün her biri aynı iki kolonlu layout'ta sağ-sol sıra değiştiriyor. İkinci modülden sonra sürpriz azalıyor. UI örnekleri gerçek bir akışa bağlanmadığı için “özellik kataloğu” hissi oluşuyor.

Çözüm: yedi bağımsız demo yerine tek bir **pinned product narrative** içinde 5 anlamlı state. Kullanıcı aynı iş emrinin nereden nereye gittiğini görmeli.

#### P1.5 Mobilde showcase açıklaması kayboluyor

`max-width:900px` altında `.sc-copy` tamamen `display:none`. Kullanıcı sekme adını ve mockup'ı görüyor fakat “neden önemli?” metnini kaybediyor. Mobilde tam metin yerine 1 başlık + 1 kısa sonuç cümlesi kalmalı.

#### P1.6 Gerçek ürün kanıtı yetersiz

Mockup'lar görsel olarak temiz fakat HTML ile üretilmiş pazarlama simülasyonları. “Ürünün çalıştığını görün” iddiasının altında gerçek uygulama ekranı olmaması dikkatli alıcıda şüphe yaratır.

Öneri:

- Demo tenant ile gerçek ürün ekranları alınmalı.
- İsimler, varlık kimlikleri ve müşteri verileri sanitize edilmeli.
- Ekranlar statik screenshot olmak zorunda değil; gerçek komponentlerin read-only demo sürümü kullanılabilir.
- Her demo frame'de açıkça `DEMO DATA` işareti bulunmalı.

#### P1.7 Sürekli büyük blur katmanları maliyetli

Üç büyük fixed aurora blob'u `filter: blur(72px)` ve sürekli transform ile çalışıyor. Reveal elemanlarında kalıcı `will-change`, showcase geçişlerinde blur/filter var. Orta segment mobil cihazda GPU belleği ve compositing maliyeti büyür.

Aurora hero ile sınırlandırılmalı; offscreen olduğunda durmalı. Blur yerine pre-rendered/noise gradient veya düşük çözünürlüklü texture tercih edilmeli.

#### P1.8 Beş font ailesi indiriliyor

Default tasarım üç aile kullanırken Google Fonts URL'si Space Grotesk ve Archivo alternatiflerini de yüklüyor. Bunlar yalnız internal tweak panel için. Prod'da iki ana aile + küçük mono subset yeterli; mümkünse self-host WOFF2.

### P2 — Polish

- `favicon.ico` local testte 404; favicon/manifest paketi tamamlanmalı.
- Mobil nav'da hero CTA ile sabit nav CTA üst üste yoğun satış baskısı yaratıyor; nav CTA “Demo” şeklinde kompaktlaştırılabilir.
- Sektör dizinindeki 11 satır mobilde uzun. Önce 5 ana örnek + “Tüm 11 sektör” açılımı daha iyi ritim verir.
- Genel sayfa arka planındaki aurora bütün bölümlerde aynı görsel sıcaklığı verdiği için bölüm geçişleri yeterince ayrışmıyor.
- Placeholder founder SVG'leri public sayfada kullanılmamalı; gerçek portre yoksa portresiz editorial biyografi daha dürüst.

---

## 4. Ana görsel seti — dosya bazında audit

### Setin genel karakteri

Güçlü ortak dil:

- Petrol/mavi gece + amber çalışma ışığı
- Sis, buhar ve atmosferik derinlik
- Makine veya altyapıya yakın, dramatik kamera
- Premium industrial-cinematic his

Riskli ortak dil:

- Görsellerin çoğunda sağ altta aynı dört uçlu yıldız baked-in. Bu Neryth işaretiyse HTML/SVG overlay olmalı; kaynak piksele gömülmemeli. Üretim aracı/watermark ise prod'da kesinlikle kalmamalı.
- Makine üzerindeki küçük etiketler ve konteyner yazıları sentetik/gibberish görünüyor.
- Her görselde aynı sis + amber projektör + petrol gökyüzü kullanımı seti tutarlı kılıyor ama aynı zamanda “tek prompt ailesi” hissini kuvvetlendiriyor.
- İnsan, gerçek saha davranışı, PPE ve ürün kullanım anı yok. Sonuç atmosferik ama kanıtsız.
- 1500 px genişlik retina full-bleed için yetersiz; 1920–2560 px kaynak veya AVIF/WebP responsive set gerekli.

| Dosya | Karar | Görsel değerlendirme |
|---|---|---|
| `hero.jpg` · 1500×837 | **Mood ref olarak tut, üretimde yenile** | Kompozisyon güçlü; liman + rafineri karışımı Neryth'in çok sektör fikrini taşıyor. Sağ taraf yoğun, sol orta metin/crop için iyi. Ölçek/tesis birleşimi fazla kusursuz ve CG hissi yüksek. |
| `manifesto.jpg` · 1500×837 | **Tutulabilir / daha yüksek çözünürlük üret** | Aşınmış yatak yüzeyi bakım problemini en iyi anlatan görsel. Gerçek arıza semantiği var. Amber ışık biraz dramatize ama marka uyumlu. |
| `end-frame.jpg` · 1500×818 | **Retouch veya yenile** | Güçlü kapanış, iyi negatif alan. Konteyner yazıları ve vinç geometrisi generative hissi veriyor; CTA arkasında düşük opacity bunu gizlese de premium prod için temizlenmeli. |
| `denizcilik.jpg` · 1500×837 | **Tutulabilir / provenance doğrula** | Geminin gövde kütlesi etkileyici, sis iyi. Gemi üst detayları yumuşak; tekrar eden yıldız işareti sorun. Mobil crop'ta gemi kimliği kaybolmamalı. |
| `havacilik.jpg` · 1500×837 | **Tutulabilir / teknik QA** | Türbin kanatları güçlü radial kompozisyon sunuyor. Havacılık sektörü hemen okunuyor. Küçük işaret/numaralar sentetik; gerçek motor referansı ile teknik doğruluk kontrolü gerekli. |
| `uretim.jpg` · 1500×837 | **Güçlü ama güvenlik anlatısını düzelt** | Setin en yüksek enerjili frame'i. Freze + kıvılcım “üretim”i anında anlatıyor. Ancak kontrolsüz kıvılcım güvenlik algısını zedeleyebilir; kapalı/korumalı machining veya PPE bağlamı tercih edilmeli. |
| `enerji.jpg` · 1024×559 | **Yenile** | Rüzgâr türbini kanadı/şaftı dramatik fakat zemindeki pozisyon ve kesik parça ilişkisi belirsiz. Enerji yerine “düşmüş büyük parça” hissi verebilir. Çözünürlük de düşük. |
| `insaat.jpg` · 1500×818 | **Mood ref, teknik retouch** | Siluet net, amber ışık güzel. Vinç kabloları ve küçük etiketler yapay; sahada insan/PPE veya gerçek iş aktivitesi yok. |
| `su-atik.jpg` · 1500×818 | **Yenile veya yeniden brief et** | Pompa ve boru ağı okunuyor; ama buhar/ışık ile enerji tesisi gibi de algılanabilir. Su/atık için ıslak yüzey, numune, arıtma tankı veya membran gibi daha sektör-spesifik kanıt gerekli. |
| `telekom.jpg` · 1500×818 | **Yenile veya teknik QA** | Telekom kulesi anlaşılır; benzer dağ/sis/amber fonunun başka sektörlerle tekrarı AI paket hissini yükseltiyor. Anten geometrileri referans fotoğrafla doğrulanmalı. |
| `genel.jpg` · 800×1000 | **P0 — değiştir** | Görsel değil, placeholder poster. |
| `lojistik.jpg` · 800×1000 | **P0 — değiştir** | Görsel değil, placeholder poster. |
| `tarim.jpg` · 800×1000 | **P0 — değiştir** | Görsel değil, placeholder poster. |
| `tesis.jpg` · 800×1000 | **P0 — değiştir** | Görsel değil, placeholder poster. |

### Görsel strateji kararı

Yeni set %100 “epic empty machinery” olmamalı. Önerilen dağılım:

- %35 **macro maintenance truth:** aşınma, ölçüm, bağlantı, kalibrasyon
- %30 **human field evidence:** eldivenli teknisyen, tablet/telefon, fotoğraf kanıtı, QR, imza; yüz göstermeden de olabilir
- %20 **wide sector context:** liman, hangar, üretim hattı, arıtma tesisi
- %15 **real product UI:** sanitize edilmiş Neryth ekranı ve sahadaki cihaz

Bu karışım atmosferi korur, “AI moodboard” hissini azaltır ve ürünü gerçek işe bağlar.

---

## 5. Önerilen sıfırdan tasarım yönleri

### Yön A — **Living Maintenance Blueprint** — önerilen

**Okul:** Pentagram tarzı bilgi mimarisi + Linear'ın sakin ürün kanıtı + kontrollü cinematic motion
**Neden uyuyor:** Neryth bir eğlence markası değil; WOW etkisi güveni bozmadan gelmeli. Bu yön sıcak editorial kimliği korur, ürün ve bakım sürecini tek yaşayan şema haline getirir.

İmza hareketleri:

- Hero'da tek amber “iş sinyali” çizgisi doğar.
- Çizgi, sektör atlasında bağlantı yolu; ürün turunda iş emri durum çizgisi; raporda KPI eğrisi olur.
- Gerçek UI komponentleri FLIP ile sahne değiştirir.
- Fotoğraflar teknik çizim maskelerinden açılır; rastgele reveal değil, “inspeksiyon penceresi” metaforu.
- Tipografi büyük ve sakin; esas hareket veri/iş akışında.

### Yön B — **Night Shift Command**

**Okul:** Active Theory / FIELD.IO benzeri daha deneysel launch experience
**İmza:** koyu petrol zemin, volumetric ışık, WebGL veya video tabanlı sahne, yüksek kontrast UI overlay.

Artısı: ilk 10 saniyede yüksek sinema etkisi.
Eksisi: CMMS satın alma güvenini “oyun/film sitesi” hissine kaydırabilir; mobil ve performans maliyeti yüksek. Ana yön olarak önermiyorum, yalnız kampanya microsite'ı olabilir.

### Yön C — **Field Journal**

**Okul:** Kenya Hara / Aesop benzeri sessiz premium editorial + gerçek saha fotoğrafçılığı
**İmza:** büyük beyaz alan, siyah-beyaz/amber fotoğraf, saha notu tipografisi, çok az hareket.

Artısı: güvenilir, insan odaklı, hızlı.
Eksisi: “modern teknoloji platformu” ve WOW beklentisini tek başına karşılamayabilir.

### Seçim

**Yön A ana sistem olmalı.** Yön B'den yalnız açılış/kapanış sinematografisi, Yön C'den gerçek insan ve editorial dürüstlük alınmalı.

---

## 6. Yeni motion dili

### 6.1 Motion ilkeleri

1. **Motion = durum değişimi.** Hareket yalnızca bakım işinin ilerlediğini göstermeli.
2. **Birincil varlık kimliğini korur.** İş emri kartı yok olup başka kart gelmez; aynı kart boyut/konum/rol değiştirir.
3. **Scroll kullanıcı kontrolüdür.** Ana anlatı scroll progress'e bağlı; kendi kendine kaçmaz.
4. **Önce anlam, sonra gösteri.** Bir animasyon kaldırıldığında bilgi kayboluyorsa static fallback aynı bilgiyi açıkça göstermeli.
5. **Bir viewport'ta tek kahraman hareket.** Aynı anda blur, parallax, type split, chart draw ve cursor glow çalışmamalı.
6. **Endüstriyel tempo.** Hızlı zıplama değil; ölçülü, kararlı, “heavy machinery” easing.

### 6.2 Motion token önerisi

| Token | Değer | Kullanım |
|---|---:|---|
| `motion.micro` | 140–180 ms | hover, focus, icon state |
| `motion.component` | 280–420 ms | card FLIP, tab, button |
| `motion.scene` | 650–900 ms | section state değişimi |
| `motion.cinematic` | scroll-scrub 0.6–1.0 catch-up | pinned narrative |
| `ease.enter` | `cubic-bezier(.16,1,.3,1)` | content reveal |
| `ease.transform` | `cubic-bezier(.22,.61,.36,1)` | UI state |
| `ease.heavy` | `cubic-bezier(.65,0,.35,1)` | büyük mekanik morph |

### 6.3 Teknik yöntem seçimi

#### Scroll choreography

Kompleks pinned anlatı için **GSAP ScrollTrigger** mantıklı. Resmi doküman pin, scrub, snap, responsive matchMedia ve refresh mekanizmalarını doğrudan destekliyor: [GSAP ScrollTrigger](https://gsap.com/docs/v3/Plugins/ScrollTrigger/).

Basit reveal/progress için native CSS scroll-driven animation kullanılabilir; kompleks sahneyi iki farklı motorla aynı elementte kontrol etmemek gerekir: [MDN scroll-driven timelines](https://developer.mozilla.org/en-US/docs/Web/CSS/Guides/Scroll-driven_animations/Timelines).

#### FLIP

İş emri kartı, durum chip'i, teknisyen avatarı ve KPI sayısını farklı DOM düzenleri arasında taşımak için FLIP kullanılmalı. GSAP Flip; konum, boyut ve rotasyonu yakalayıp DOM değişiminden sonra süreklilik kuruyor: [GSAP Flip](https://gsap.com/docs/v3/Plugins/Flip/).

#### SVG/path morph

Yalnız şu semantik dönüşümlerde kullan:

- Neryth ring → iş emri durum halkası
- Amber hat → workflow connector → chart line
- QR köşe çerçevesi → fotoğraf kanıt çerçevesi
- Uyarı üçgeni → tamamlanmış check işareti

Path'ler eşlenemiyorsa explicit shape normalization veya [GSAP MorphSVG](https://gsap.com/docs/v3/Plugins/MorphSVGPlugin/) kullanılmalı. Ana body copy üzerinde dekoratif blob morph yapılmamalı.

#### Masked image reveal

- `clip-path: inset()` veya SVG mask ile “inspection aperture” açılması
- Mask kenarı hairline amber; sanki bir teknik tarama alanı
- Görsel full-bleed olduktan sonra mask çizgisi UI panel sınırına dönüşür
- Blur reveal yerine scale + clip tercih edilir; daha keskin ve daha ucuz

#### Typography transitions

- H1 satır bazında maskeden yükselir; harf bazında rastgele scramble yok.
- “Platform da öyle” vurgu cümlesi renk değiştirmek yerine sektör terimleriyle kısa, kontrollü metin swap yapabilir.
- Screen reader için tek, sabit başlık; görsel span'lar `aria-hidden`, tam metin `aria-label` veya visually-hidden node ile korunmalı.
- Body copy asla scroll sırasında okunamaz hale gelmemeli.

#### Sayfalar arası süreklilik

Sektör satırındaki numara, başlık ve image mask; detay sayfasında aynı varlık olarak devam edebilir. Multi-page yapı için View Transition API progressive enhancement olarak uygundur; destek yoksa normal navigasyon bozulmadan devam eder: [MDN View Transition API](https://developer.mozilla.org/en-US/docs/Web/API/View_Transition_API), [kullanım rehberi](https://developer.mozilla.org/en-US/docs/Web/API/View_Transition_API/Using).

### 6.4 Kaçınılacak yöntemler

- Scroll pozisyonunu ele geçiren smooth-scroll/snap zorlaması
- Her bölümde farklı easing ve farklı efekt
- Uzun full-screen video preload
- Cursor trail, particle field ve sürekli noise shader'ı aynı anda kullanmak
- İçerik okumayı beklemeden autoplay sahne değiştirmek
- Mobilde yatay scroll zorlamak
- Kritik metni canvas içine çizmek

---

## 7. Önerilen scroll storyboard

Bu storyboard yaklaşık 8–10 viewport'luk bir ana sayfa içindir. “Uzun” hissettirmemesi için bir sonraki sahne bir öncekinin öğesini devralır.

### Sahne 0 — First paint / 0–0.8 sn

- Sıcak kâğıt zemin ve NERYTH wordmark anında görünür; preloader yok.
- H1 ilk HTML paint'te mevcuttur; JS gelmezse sayfa eksiksiz okunur.
- Amber ring bir kez 160° döner ve durur. Sürekli spinner değil.

### Sahne 1 — Hero / 0–120vh

**Anlatı:** “Bakımın dili değişir; sistem de uyum sağlar.”

1. H1 satırları 90 ms stagger ile maskeden gelir.
2. “Platform da öyle” altından çıkan amber çizgi sağa uzar.
3. Kullanıcı scroll ettikçe çizgi bir inspection frame oluşturur.
4. `hero.jpg` bu frame içinden açılır; 40% progress'te fotoğraf ekranın %60'ını, 100% progress'te full-bleed bandı kaplar.
5. Hero CTA sabit kalmaz; fotoğraf full-bleed olduğunda küçük sticky “Demo” aksiyonuna devredilir.

**Mobil:** pin yok; başlık → CTA → 16:10 image. Mask reveal 240 ms entrance, scroll-scrub yok.

### Sahne 2 — Field truth / 120–210vh

**Anlatı:** “İş sahada olur; kanıt orada doğar.”

- Hero fotoğrafı 60–80vh boyunca sticky kalır.
- İçinden üç gerçek veri noktası sırayla belirir: `Fotoğraf`, `Sayaç`, `İmza`.
- Noktalar hotspot gibi yanıp sönmez; scroll progress ile amber çizgi üzerinde açılır.
- Son noktadaki telefon frame'i bir sonraki ürün sahnesine FLIP ile taşınır.

### Sahne 3 — Sector atlas / 210–370vh

**Anlatı:** “Aynı akış, sektörün gerçek diliyle.”

- Sol tarafta 11 sektör numarası; sağda tek büyük image stage.
- İlk 5 sektör scroll ile aktif olur: Denizcilik, Havacılık, Üretim, Enerji, Su & Atık.
- Aktif sektör değişirken görüntü crossfade yapmaz; teknik çizim maskesi yön değiştirir ve yeni fotoğrafı açar.
- Terminoloji chip'leri FLIP ile yer değiştirir: `Klas/Bayrak` → `Part-145` → `OEE` → `LOTO`.
- Kalan 6 sektör tek kompakt grid + “Tüm sektörleri gör” ile sunulur.

**Mobil:** yatay carousel değil; 3 featured card + açılır tüm sektör listesi. Tap ile görsel değişir, autoplay yok.

### Sahne 4 — One work order / 370–640vh

**Ana WOW bölümü; 270vh pinned narrative.**

Tek bir sanitize edilmiş iş emri kullanılır: `WO-DEMO-2041`.

| Scroll progress | UI state | Motion |
|---:|---|---|
| 0–18% | Arıza kaydı açılır | Fotoğraf frame'i work-order card'a FLIP; amber signal `Açık` chip olur. |
| 18–36% | Yetkinliğe göre atama | Teknisyen chip'i queue'dan karta taşınır; SLA halkası morph olur. |
| 36–58% | Mobil checklist | Desktop card phone frame'e küçülür; QR köşeleri checklist progress'e dönüşür. |
| 58–78% | Offline → sync | Ağ çizgisi kesik görünür; kullanıcı ilerledikçe parçalar birleşir. “Sync” yalnız sonuç durumunda görünür. |
| 78–100% | Yönetim raporu | Aynı amber status çizgisi KPI trend line'a dönüşür; kart kapanış kanıtına yerleşir. |

Bu bölüm, mevcut yedi ayrı tour ekranının büyük kısmını tek anlaşılır hikâyede birleştirir.

### Sahne 5 — AI with receipts / 640–740vh

**Anlatı:** “Cevap değil; kaynaklı cevap.”

- Gerçek/sanitize edilmiş manual PDF sayfası solda.
- Kullanıcının sorusu sağdan gelir; manual üzerindeki ilgili paragraf maskeyle vurgulanır.
- Vurgu çizgisi cevap kartına path morph ile bağlanır.
- Cevabın altında `MAN-DEMO-001 · §6.3 · s.142` açıkça görünür.
- “AI orb” dekoratif dönmez; yalnız retrieval sırasında kısa progress verir ve durur.

### Sahne 6 — Trust rail / 740–830vh

**Anlatı:** “Tenant, facility, role.”

- Üç güven sınırı büyük iddia kartı yerine tek bir sistem şemasıyla gösterilir.
- Yalnız doğrulanmış iddialar yayınlanır.
- Sertifika yoksa logo/rozet gösterilmez. “SOC 2 ready” gibi muğlak ifade kullanılmaz.
- Güvenlik detayı isteyen kullanıcı gerçek security/DPA sayfasına gider.

### Sahne 7 — Proof / 830–900vh

İdeal içerik sırası:

1. Gerçek beta müşterisi veya doğrulanabilir sektör pilotu — varsa
2. Mevcut değilse ürün kullanım metriği — yalnız gerçekse
3. Hiçbiri yoksa dürüst “Özel beta 2026” + 20 dakikalık scenario demo

Sahte müşteri logosu, yapay testimonial veya doğrulanmamış metrik kullanılmamalı.

### Sahne 8 — Closing loop / 900–1000vh

- Hero'daki amber çizgi yeniden görünür; şimdi tamamlanmış workflow hattıdır.
- Gece liman fotoğrafı `end-frame` benzeri bir kapanış frame'ine açılır.
- H1'in cevabı gelir: “Bakımın dili değişir. Kayıt tek yerde kalır.”
- Tek birincil CTA: `Kendi senaryonla gör`.
- İkincil: `Ürünü incele`.

---

## 8. Mobil strateji

Mobil desktop'un sıkıştırılmış hali olmamalı. Kullanıcının parmağı ve kısa dikkat penceresi ana kısıt.

### Layout

- Breakpoint yerine container tabanlı düzen düşünülmeli.
- Hero başlığı 40–48 px aralığında; 4 satırdan fazla olmamalı.
- Nav CTA `Demo` olarak kısaltılabilir; burger ile aynı görsel ağırlıkta olmamalı.
- Pinned sahneler mobilde normal akışa dönüşür; maksimum sticky süre 80–100vh.
- Product story 5 compact card halinde; aktif kartta gerçek mini UI ve 1 sonuç cümlesi.
- 11 sektörün tamamı ilk akışta açık gösterilmez.

### Motion

- Scroll-scrub yerine enter/state transition.
- Parallax maksimum 8–12 px; tercihen kapalı.
- Mask reveal 240–320 ms.
- FLIP yalnız kart → detay veya chip → card gibi küçük kapsamda.
- Touch kullanıcısına hover bağımlı bilgi yok.
- Autoplay yok; swipe/tap ile state değişimi.

### Görsel crop

Her ana fotoğraf için iki ayrı art-direction kaynağı:

- Desktop: 16:9 veya 16:10, ana obje center-right/center-left safe zone ile
- Mobile: 4:5, bağımsız crop; desktop dosyasını ortadan kesmek yok

`<picture>` + `media` + `srcset/sizes` kullanılmalı.

---

## 9. Reduced-motion ve erişilebilirlik sözleşmesi

Mevcut temel iyi, fakat prod sözleşmesi daha katı olmalı.

### `prefers-reduced-motion: reduce`

- Tüm pin/scrub timeline'ları kurulmadan atlanır.
- Görseller final mask state'inde statik görünür.
- UI state'leri carousel yerine alt alta veya seçilebilir tab olarak görünür.
- Parallax, blur, zoom, cursor-follow, typewrite ve autoplay kapanır.
- Chart çizgisi animasyonsuz tam görünür.
- View Transition `skipTransition()` veya normal navigasyon fallback'i kullanır.
- 100–160 ms opacity değişimi kabul edilebilir; mekânsal hareket kullanılmaz.

### Dinamik değişiklik

`matchMedia('(prefers-reduced-motion: reduce)')` yalnız load anında okunmamalı; `change` listener ile açık timeline'lar öldürülmeli/yeniden kurulmalı.

### İçerik ve kontrol

- Her animasyon state'i DOM'da anlaşılır başlık/label taşır.
- Tablar `role=tab`, `aria-selected`, arrow-key navigation ve bağlı `tabpanel` ile tamamlanır.
- Autoplay varsa görünür pause butonu; fakat önerilen ana anlatıda autoplay yok.
- `document.visibilityState === 'hidden'` olduğunda timer ve rAF durur.
- Focus sırası görsel FLIP sırasından etkilenmez.
- Dekoratif çizgiler `aria-hidden`; kritik veri canvas/SVG içinde tek başına kalmaz.

MDN de scroll-driven animasyonlarda reduced-motion tercihinin dikkate alınmasını açıkça öneriyor: [MDN scroll-driven timelines](https://developer.mozilla.org/en-US/docs/Web/CSS/Guides/Scroll-driven_animations/Timelines).

---

## 10. Performans bütçesi

WOW ancak akıcıysa WOW'dur; 20 fps'te sinema değil PowerPoint olur.

### Transfer bütçesi — mobile cold load

| Kaynak | Hedef |
|---|---:|
| Initial HTML | ≤ 25 KB Brotli |
| Critical CSS + page CSS | ≤ 35 KB Brotli |
| Initial JS, GSAP dahil | ≤ 110 KB Brotli |
| Lazy motion chunk | ≤ 30 KB Brotli |
| Fontlar toplam | ≤ 120 KB WOFF2 |
| LCP hero görseli | ≤ 180 KB AVIF/WebP |
| İlk viewport toplam transfer | ≤ 650–750 KB |
| Tüm ana sayfa, tüm lazy media dahil | ≤ 3.0 MB |

### Runtime bütçesi

- LCP: p75 ≤ 2.5 sn; iç hedef 2.2 sn
- INP: p75 ≤ 200 ms
- CLS: ≤ 0.05
- 60 fps hedefi; frame main-thread işi ≤ 8 ms ortalama
- 50 ms üzeri long task: ana scroll sırasında 0
- Aynı anda aktif büyük blur/filter katmanı: maksimum 1
- `will-change`: yalnız aktif sahnede; sahne bitince kaldırılır
- Offscreen infinite animation: 0
- DOM: ana sayfa ≤ 1,500 node hedefi

Web.dev iyi LCP için 2.5 saniye veya altını ve LCP görselini lazy-load etmemeyi öneriyor: [Optimize LCP](https://web.dev/articles/optimize-lcp). İlk viewport dışındaki medya ise lazy yüklenmeli; aşırı lazy loading de LCP'yi kötüleştirebilir: [The performance effects of too much lazy loading](https://web.dev/articles/lcp-lazy-loading).

### Uygulama notları

- Hero `<img>` HTML'de doğrudan keşfedilebilir olmalı; `fetchpriority="high"`, sabit `width/height` ve responsive source.
- 11 sektör görseli ilk yükte indirilmemeli; aktif + sonraki bir frame preload.
- Üç fixed 72px blur yerine sıkıştırılmış gradient/noise asset veya tek pseudo-element.
- Google Fonts yerine self-host subset; tweak için ek iki aile prod'dan çıkarılmalı.
- Scroll listener'lar tek motion orchestrator altında toplanmalı.
- `content-visibility:auto` uzun alt bölümlerde ölçülerek kullanılabilir; pinned scene container'ına körlemesine eklenmemeli.
- Görsel decode ve GSAP timeline init, input/scroll sırasında aynı frame'e yığılmamalı.

---

## 11. No-leak ve public asset gate

### Bu incelemede doğrulananlar

- 14 JPG içinde görünür EXIF/author/GPS/software metadata bulunmadı.
- Hard-coded API key, token, private key, password veya production IP izi bulunmadı.
- Mockup verileri `MV Demo Star`, `WO-2041`, `Mert Yılmaz/Morgan Reyes` gibi demo içerik; gerçek müşteri verisi olduğuna dair kanıt yok.

### Yine de kapatılması gereken leak sınıfları

1. Public HTML yorumlarındaki internal TODO/legal notları
2. Founder placeholder asset adları ve placeholder portreler
3. Prod dışı tweak/edit panel ve wildcard `postMessage`
4. Source map, directory listing, `.DS_Store`, zip, backup ve edit dosyalarının public root'a girmesi
5. Gerçek ürün screenshot'larında kullanıcı adı, e-posta, gemi/tesis kimliği, doküman adı, tenant/facility UUID, internal URL
6. Baked-in image watermark/provenance işareti
7. Google Fonts üzerinden gereksiz third-party request; cookie/privacy metni ile teknik gerçeklik aynı olmalı
8. Doğrulanmamış security/certification iddiaları

### Build-time no-leak kontrol listesi

- [ ] HTML comments strip
- [ ] `TODO|FIXME|placeholder|localhost|127.0.0.1|api_key|secret|token` content scan
- [ ] Source map public değil
- [ ] Image metadata strip ve OCR ile görsel içi e-posta/ID taraması
- [ ] Screenshot fixture'ları yalnız `DEMO` tenant'tan
- [ ] Public asset manifest allowlist
- [ ] External domains allowlist
- [ ] CSP ve frame policy doğrulaması
- [ ] Newsletter/form gerçek endpoint ve consent kontrolü
- [ ] Hukuki/security copy owner approval
- [ ] Production crawl ile 404, hidden file ve directory listing kontrolü

---

## 12. Image generation / fotoğraf üretim planı

Image generation bir “eksik JPEG doldurma” işi olarak değil, art-direction pipeline olarak yürütülmeli.

### Önce üretilmesi gerekenler

| Öncelik | Varlık | Çıktı |
|---|---|---|
| P0 | Lojistik | Soğuk zincir depo/filo bakım sahnesi; 16:10 + 4:5 |
| P0 | Tarım | Sera sulama pompası/ekipman bakım sahnesi; 16:10 + 4:5 |
| P0 | Tesis | HVAC/chiller/asansör bakım bağlamı; 16:10 + 4:5 |
| P0 | Genel | Sektör nötr, gerçek teknisyen + varlık + tablet; 16:10 + 4:5 |
| P1 | Hero master | Liman/üretim/enerji kesişimi ama fiziksel olarak tutarlı; 2400×1350 + 1200×1500 |
| P1 | Field evidence | Eldivenli teknisyen, QR/fotoğraf/sayaç; yüz ve müşteri işareti yok |
| P1 | Water & Waste | Numune/pompa/arıtma bağlamı daha net |
| P1 | Energy | Trafo veya wind-turbine maintenance, gerçek mekanik bağlam |
| P2 | Closing frame | Hero ile aynı dünyanın gece/dawn devamı |

### Stil bible

- Renk: deep petroleum blue, muted cyan shadow, tungsten amber practical light
- Kamera: 35 mm wide context; 85–100 mm macro maintenance detail
- Lens: kontrollü depth-of-field; aşırı bokeh yok
- Doku: yağ, çizik, yoğuşma, gerçek materyal kusuru
- Işık: tek motivasyonlu practical source; her yerde aynı sis/projektör yok
- İnsan: gerçek PPE, doğru eldiven/kask/gözlük; anatomik ve görev açısından QA
- Negatif alan: desktop ve mobile copy safe-zone ayrı
- Kesin yasak: gömülü yazı, logo, yıldız, watermark, okunamayan label, müşteri ismi, sahte sertifika

### Prompt iskeleti

> Documentary industrial maintenance photography, [sector-specific real task], technically plausible equipment geometry, one trained technician using [tool/device], correct PPE, deep petroleum-blue ambient light with restrained tungsten work light, natural material wear and condensation, realistic lens behavior, editorial composition with [left/right] negative space, no logo, no text, no watermark, no brand labels, no unsafe behavior, no fantasy machinery.

### Üretim akışı

1. 2 master frame ile look-development; 11 sektöre hemen dağılma.
2. Onaylanan frame'den palette/camera/light referans sheet.
3. Aynı art direction ile sektör seti.
4. Her frame için teknik sektör QA: ekipman geometrisi, PPE, fiziksel bağlantılar, etiketler.
5. 200% zoom AI-artifact kontrolü: kablo, el, vida, blade, rail, yazı.
6. Desktop/mobile crop ayrı üretim veya kontrollü outpaint.
7. Metadata strip, provenance/license kaydı.
8. AVIF/WebP responsive encode + JPEG fallback.
9. Gerçek cihazda contrast/crop testi.

### Hangi görseller AI ile üretilmemeli

- Ürün UI screenshot'ları
- Müşteri logosu/testimonial portresi
- Sertifika/uyumluluk belgesi
- “Gerçek tesis” diye sunulacak kanıt görseli
- Güvenlik mimarisi şeması içindeki teknik iddialar

---

## 13. Güncel referanslardan çıkarılan dersler

### Linear — sakin ürün kanıtı

Linear'ın kendi 2026 design refresh yazısı “dikkati hak etmeyen öğelerin yarışmaması” ve “yapının görünmek yerine hissedilmesi” ilkelerini açıkça tarif ediyor: [A calmer interface for a product in motion](https://linear.app/now/behind-the-latest-design-refresh). Neryth için ders: motion ve hairline sistemi ürün kanıtını desteklemeli, kendisi başrol olmamalı.

[Linear Mobile](https://linear.app/mobile) ürün hikâyesini gerçek kullanım senaryoları ve gerçek UI çevresinde kuruyor. Neryth mobil sahne anlatısı da “özellik listesi” değil, teknisyenin gününü göstermeli.

### Apple — chapter-based product story

[AirPods Pro ürün sayfası](https://www.apple.com/airpods-pro/) tek ürünü highlights, closer look, teknik mimari, kullanım ve closing bölümlerine ayırıyor. Neryth için kopyalanacak şey Apple görünümü değil; her chapter'ın tek kanıt ve tek ana görsel taşıması.

### Lusion — look-dev ve performans birlikte düşünülmeli

Lusion, [Of The Oak](https://lusion.co/projects/of_the_oak/) projesinde karmaşık WebGL varlıklarını custom format/instancing ile 3.5 MB seviyesine indirdiğini açıklıyor. Ders: 3D kullanılırsa önce performans pipeline'ı tasarlanmalı.

[Max Mara: Bearing Gifts case study](https://lusion.co/projects/maxmara_bearings_gifts/) erken look-development, cihazlar arası akıcılık ve pre-baked ışık kararını özellikle vurguluyor. Neryth'te de 11 görseli üretmeden önce 2 master frame ile kalite/performance kalibrasyonu yapılmalı.

### Teknik motion kaynakları

- [GSAP ScrollTrigger](https://gsap.com/docs/v3/Plugins/ScrollTrigger/)
- [GSAP Flip](https://gsap.com/docs/v3/Plugins/Flip/)
- [GSAP MorphSVG](https://gsap.com/docs/v3/Plugins/MorphSVGPlugin/)
- [MDN Scroll-driven animation timelines](https://developer.mozilla.org/en-US/docs/Web/CSS/Guides/Scroll-driven_animations/Timelines)
- [MDN View Transition API](https://developer.mozilla.org/en-US/docs/Web/API/View_Transition_API)
- [web.dev Optimize LCP](https://web.dev/articles/optimize-lcp)

---

## 14. Uygulama fazları

### Faz 0 — No-leak ve doğruluk kapısı

- Internal TODO/public comment temizliği
- Tweak/edit protokolünü prod'dan çıkarma
- Newsletter ve login davranışını gerçek akışla eşleme
- Security/legal claim owner onayı
- Demo data standardı

**Çıkış kriteri:** public build'de secret/TODO/placeholder/source-map taraması temiz.

### Faz 1 — Art direction proof

- Yön A için desktop ve mobile hero storyboard
- 2 master image look-dev
- Gerçek ürün demo dataset ve screenshot planı
- Motion token ve reduced-motion sözleşmesi

**Çıkış kriteri:** 1440 ve 390 px'te statik Figma/HTML v0 yön onayı.

### Faz 2 — Motion prototype

- Hero mask → field frame
- Sector atlas 3 örnek state
- One work order pinned narrative'in ilk 3 state'i
- Reduced-motion paralel prototipi

**Çıkış kriteri:** gerçek cihazda 60 fps'e yakın; içerik JS olmadan okunabilir.

### Faz 3 — Full landing

- 5 state work-order story
- AI citation scene
- Trust rail ve CTA loop
- MPA view transitions progressive enhancement
- Mobil ayrı choreography

**Çıkış kriteri:** keyboard/touch/reduced-motion ile tam kullanılabilir.

### Faz 4 — Asset production

- 4 placeholder sektör P0
- Hero/closing master
- Human field evidence
- AVIF/WebP art direction set
- Provenance ve QA

### Faz 5 — Quality gate

- 390, 430, 768, 1024, 1440, 1920 px visual QA
- Safari iOS, Chrome Android, desktop Chrome/Firefox/Safari
- Lighthouse/Web Vitals
- Motion frame profiling
- Axe + keyboard + screen reader smoke
- Public crawl/no-leak scan
- Form endpoint/error/offline states

---

## 15. Kabul kriterleri

### Tasarım

- İlk 5 saniyede “çok sektörlü bakım platformu” anlaşılır.
- Her ana hareket ürün veya bakım state değişimine bağlıdır.
- Sayfa boyunca en az bir varlık kimliğini koruyarak 3+ role morph eder.
- Aynı layout ikiden fazla art arda tekrarlanmaz.
- Gerçek/sanitize edilmiş ürün kanıtı hero sonrası ilk 50% içinde görünür.

### Mobil

- Yatay scroll yok.
- Autoplay yok.
- Critical copy gizlenmiyor.
- CTA ve menu çakışmıyor.
- Her fotoğraf için mobile art-direction source var.

### Motion/a11y

- Reduced-motion altında pin, parallax, typewrite ve autoplay sıfır.
- Focus sırası DOM sırasıyla tutarlı.
- Tab/scene değişimi keyboard ile kontrol edilebilir.
- `visibilitychange` offscreen motion'u durduruyor.

### Performans

- LCP ≤ 2.5 sn p75 hedefi
- INP ≤ 200 ms p75
- CLS ≤ 0.05
- İlk viewport ≤ 750 KB transfer
- Ana scroll sırasında 50 ms üzeri long task yok

### No-leak

- Public kaynakta TODO/FIXME/placeholder/internal host yok.
- Public image metadata ve OCR taraması temiz.
- Gerçek müşteri/tenant/facility/user verisi yok.
- Doğrulanmamış güvenlik/sertifika iddiası yok.
- Source map ve internal editor protokolü yok.

---

## 16. Son tavsiye

V6'yı çöpe atmak yanlış olur; iyi olan kısmı zaten bulunmuş: sıcak editorial sistem, amber–petrol renk dünyası, büyük tipografi ve endüstriyel yakın planlar. Çöpe atılması gereken şey **hareketlerin birbirinden kopuk efektler olarak kalması**.

Yeni versiyonun tek cümlelik brief'i şu olmalı:

> **Bir iş emrinin arıza anından yönetim kararına kadar yolculuğunu, aynı görsel varlıkların kimliğini koruyarak morph ettiği sıcak ve sinematik bir bakım sistemi olarak göster.**

Bu yaklaşım Neryth'i “güzel landing page'i olan başka bir SaaS”tan çıkarıp, ürünün çalışma mantığını daha demo talep edilmeden hissettiren bir marka deneyimine dönüştürür.
