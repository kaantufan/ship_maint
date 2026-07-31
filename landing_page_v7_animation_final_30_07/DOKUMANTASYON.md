# Neryth Landing · Animasyon Sürümü · 30 Temmuz 2026

Bu klasör, scroll efektleri ve animasyonlu pano widget'ları eklenmiş landing
sitesinin **derlenmiş, çalışır çıktısıdır**. Kaynak dosyalar bu klasörde
değildir; buradaki HTML/CSS/JS `scripts/landing/build.mjs` tarafından üretilir.

| | |
|---|---|
| Anlık görüntü tarihi | 2026-07-30 |
| Son revizyon | 2026-07-31 · metin turu, iletişim adresi, kâğıt tonlu 3B panel |
| Dal | `codex/live-critical-fixes-2026-07-28` |
| Temel commit | `55cade1` (üstüne henüz commit edilmemiş çalışma) |
| Dosya sayısı | 61 · toplam 3.1 MB |
| Kaynak | `scripts/landing/v61-source/` + `scripts/landing/templates/v61-layout.mjs` |
| Üretim kopyası | `landing_page/` (bu klasör onun tarihli kopyası) |

## 1. Nasıl açılır

Sayfalar kök göreli yollar (`/assets/...`, `/tr/...`) kullanır, bu yüzden
`file://` ile açılmaz; bir kök sunucusu gerekir:

```bash
cd landing_page_v7_animation_final_30_07 && python3 -m http.server 8477
```

Sonra `http://localhost:8477/tr/` (Türkçe) veya `http://localhost:8477/en/`.
Depodaki test sunucusu üretim başlıklarını (CSP, Permissions-Policy,
`no-store`) da taklit eder:

```bash
LANDING_PORT=8477 node tests/landing/server.mjs
```

## 2. Dosya düzeni

```
/                          → locale geçiş kapısı (noindex)
/landing.html              → aynı kapının eski adresi (noindex)
/tr/  /tr/urun/  /tr/cozumler/  /tr/fiyatlandirma/
/tr/kaynaklar/  /tr/hakkimizda/  /tr/iletisim/
/en/  /en/product/  /en/solutions/  /en/pricing/
/en/resources/  /en/about/  /en/contact/
/assets/…                  → içerik hash'li CSS, JS, görsel, font
/sitemap.xml /robots.txt /site.webmanifest /.well-known/security.txt
*.html (kökte)             → eski adreslerden yönlendirme (noindex)
```

Varlık adları içerik hash'i taşır (`motion.40d6f22d89.css`), bu yüzden
`Cache-Control: public, max-age=31536000, immutable` ile sunulabilir.

### Çalışma zamanı dosyaları

| Dosya | Ham | Brotli | İçerik |
|---|---|---|---|
| `site.*.css` | 32.9 KB | 6.6 KB | temel tasarım sistemi (v6.css) |
| `motion.*.css` | ~38 KB | ~7.8 KB | **scroll efektleri + pano widget'ları + blueprint** |
| `pages.*.css` | 12.3 KB | 2.4 KB | sayfa bazlı bileşenler |
| `interface.*.js` | 11.9 KB | 3.0 KB | nav, çekmece, reveal, scroll sürücü yedeği, blueprint kontrolü, pupil takibi |
| `bootstrap.*.js` | 225 B | 158 B | `html.js` işareti (ilerlemeli iyileştirme anahtarı) |
| `tr/index.html` | 56.0 KB | 7.6 KB | ana sayfa (11 teknik çizim gömülü) |
| `tr/cozumler/index.html` | 66.0 KB | 8.4 KB | en ağır sayfa (11 teknik çizim gömülü) |

Bütçe durumu (kapasite `performance-budget.mjs`): HTML 8.4/30 KB, CSS 17.3/35 KB,
JS 3.3/50 KB, ana sayfa ilk viewport 571/750 KB. Hepsi limit altında.

## 3. Animasyon motoru

Tek bir sürücü deseni bütün efektleri besler:

```css
@property --p { syntax:'<number>'; inherits:true; initial-value:0 }  /* sahne 0 → 1 */
@property --c { syntax:'<number>'; inherits:true; initial-value:0 }  /* kart 0 → 1 */
@property --sd { syntax:'<number>'; inherits:true; initial-value:0 } /* sürücü var mı */
```

- **Native yol:** `animation-timeline: view()` / `scroll(root block)` destekleyen
  tarayıcılarda `--p` ve `--c` doğrudan CSS scroll timeline'ı ile animasyonlanır.
  JavaScript gerekmez.
- **Yedek yol:** desteklemeyen tarayıcılarda `interface.js` içindeki tek bir rAF
  döngüsü aynı değişkenleri `style.setProperty` ile yazar. Görsel matematik tek
  yerde (`motion.css`) kalır.
- **`--sd` kapısı:** sürücü yoksa (`html.js` yok **ve** native destek yok)
  içerik hiçbir koşulda saklanmaz; tüm açılım matematiği `--sd` ile çarpılır.
  JS kapalı ziyaretçi tam metni görür.
- **Hareket kapalı:** `prefers-reduced-motion: reduce` ya da
  `:root[data-anim="off"]` altında tüm animasyonlar `animation:none` olur ve her
  sahne dinlenme durumuna sabitlenir (`data-rest="start|mid"`). Uzun sticky
  sahneler ve yatay tur bu durumda klasik dikey yerleşime döner.

### Veri öznitelikleri

| Öznitelik | Anlamı |
|---|---|
| `data-drive="contain"` | bölüm viewportu kaplarken 0 → 1 (uzun sticky sahneler) |
| `data-drive="cover"` | bölüm görüş alanından geçerken 0 → 1 |
| `data-drive="root"` | sayfa scroll'unun tamamı 0 → 1 (nav çizgisi, apertür) |
| `data-rest="start\|mid"` | hareket kapalıyken sahnenin duracağı yer |
| `data-card` / `data-stagger="1..3"` | kart bazlı açılım ve kademe |
| `data-bp` / `data-bp-src` | blueprint çizimi ve onu tetikleyen satır |
| `data-tick`, `data-hot`, `data-active` | ray işareti ve aktif satır durumu |

## 4. Sayfa · efekt haritası

Efekt numaraları Prismic "CSS scroll effects" listesindendir.

### `/tr/` · ana sayfa
- **16 · 3D derinlik hero:** sticky sahne (165svh), altı derinlik düzlemi
  (üç onaylı fotoğraf + üç pano), kâğıt perde başlığın okunurluğunu korur.
  Turuncu/mavi dekor katmanı bilinçli olarak kaldırıldı.
- **7 · Sticky bölüm:** sol ray sabit, on bir sektör satırı akar; arkada çok
  soluk hat ızgarası bölüm ilerlemesiyle sürüklenir.
- **Blueprint sahnesi:** satırın üzerine gelince (hover / klavye odağı /
  mobilde satır ortaya gelince) o sektörün teknik çizimi rayda çizilir.
- **29 · Subgrid:** "Üç fark" ızgarasında kicker, başlık, metin ve widget
  satırları kartlar arasında aynı hatta oturur.
- **Panolar:** açılır bakım takvimi, iş kaydı kartı, durum panosu (kanban +
  halka); "Üç fark" sütunlarında tesis seçici, saha↔ofis akışı, düzen ızgarası.
- **37 · Nav:** yön duyarlı daralma + üstte scroll ilerleme çizgisi (tüm sayfalar).

### `/tr/urun/` · ürün
- **28 · Slider:** dikey scroll yatay dört adımlı turu sürükler; kâğıt tonlu
  tema, yumuşak geçiş penceresi, her adımda fotoğraf + pano.
- **27 · Ters açılım:** band fotoğrafı ve tur görselleri scroll yönünün tersine
  kayarak açılır.
- **29 · Subgrid:** dört modül hücresi (numara, başlık, açıklama) hizalı.

### `/tr/cozumler/` · çözümler
- On bir sektörün her biri: üç çözüm satırı, sektöre uygun pano, ana fotoğraf,
  **scroll ile çizilen blueprint** ve bir bağlam fotoğrafı.
- **27 · Ters açılım** dönüşümlü yönle (`sd-reveal--alt`), **7 · sticky** sektör
  çubuğu, çizimler `pathLength` normalizasyonuyla eşit hızda akar.

### `/tr/fiyatlandirma/` · fiyatlandırma
- **35 · Apertür:** hero'da teknik göz; iris scroll ile döner, **pupil imleci
  takip eder**, sayfanın ortasında bir kez kırpar. Yeni bölüm eklenmedi
  (yapı sözleşmesi: `main > section` = 2).

### `/tr/kaynaklar/` · kaynaklar
- **29 · Subgrid** yol kartları (bağlantı satırları hizalı), akış rayı panosu,
  sekiz soruluk SSS.

### `/tr/hakkimizda/` · hakkımızda
- **35 · Apertür** hero'da, **29 · Subgrid** yaklaşım ve ilke kartlarında,
  **27 · Ters açılım** ekip bölümünde.

### `/tr/iletisim/` · iletişim
- **35 · Apertür** hero'da, **27 · Ters açılım** kanal kartlarında.
  Form yok; tüm eylemler `mailto:sales@neryth.com`.

## 5. Pano widget'ları

`motion.css` içinde `dash-*` kitaplığı. Tümü **şematik**: sayı, yüzde, kod ya
da uydurma kayıt içermez; yalnız biçim ve hareket anlatır.

| Sınıf | Ne gösterir |
|---|---|
| `dash-cal` | ay çubuğu, gün başlıkları, işaretli günler, açılan gün paneli |
| `dash-wo` | iş kaydı: ilerleme, etiketler, işaretlenen adımlar, ray |
| `dash-list` | kontrol listesi satırları, sırayla işaretlenir |
| `dash-bars` | yük çubukları |
| `dash-ring` | durum halkası (konik süpürme) |
| `dash-flow` | üç düğümlü akış rayı |
| `dash-board` | kanban, kart sütun değiştirir |
| `dash-pick` | tesis / ekip seçici |
| `dash-sync` | saha ile ofis arasında akan kayıt |
| `dash-order` | dağınık kutuların düzene oturması |
| `dash-grid` | seyrek dolan dönem ızgarası |

Güvenlik kuralları: hepsi `aria-hidden="true"`, `pointer-events:none`,
sabit `aspect-ratio`, `contain:content`, `overflow:hidden`; fotoğrafın üstüne
bindirilmez; **sonsuz animasyon yoktur** (tamamı scroll timeline'ına bağlı,
ekran dışındayken bedava).

## 6. Blueprint çizimleri

On bir sektör için **katmanlı teknik çizim**: gemi, uçak, işleme merkezi, tesis
kesiti, kamyon, türbin, kule, traktör, vinç, arıtma hattı, modül dolabı.
Görsel dil mühendislik paftasından alınır (referans: animejs.com'un teknik
üslubu; çizimler ve kod Neryth için sıfırdan üretilmiştir).

Ana sayfadaki panel **3B bir çizim tablasıdır**: kâğıt tonlu yüzey, ince çizgi
işi, mono etiketler. Katmanlar ayrı SVG'lerde durur ve farklı derinliklere
yerleşir (ana hat `+26px`, detay `+10px`, notlar `-12px`, pafta `-26px`,
ızgara `-46px`), böylece panel imlece göre eğildiğinde katmanlar birbirine
göre kayar; derinlik gerçektir, gölge taklidi değildir. Sektör değişince gelen
model `rotateY(-24°)` konumundan dönerek yerine oturur.

Her çizim dört katmandan oluşur:

| Katman | İçerik | Davranış |
|---|---|---|
| `frame` | köşe registrasyon işaretleri, merkez artı, ölçek çubuğu | ana sayfada sahnede kalıcı, sektör sayfalarında bölüme ait |
| `main` | ana gövde hattı (1.6 kalınlık) | önce çizilir |
| `detail` | iç detaylar (0.9 kalınlık, daha koyu ton) | kademeli olarak sonra |
| `note` | ölçü çizgileri (ok tikli), kesit işareti, eksen, mono etiketler | en son belirir |

- Panel kendi kendine yavaşça salınır (19 saniyelik döngü); nokta alanı 34
  saniyede süzülür, tarama dokusu 7 saniyede kayar. Üçü de panel ekrandan
  çıkınca `animation-play-state: paused` ile durur, hareket azaltıldığında
  hiç çalışmaz.
- Katmanlara ölçülü `drop-shadow`, kalemin kâğıttan hafifçe ayrılması için.
- Panel eğimi imleçten gelir: `--ptr-x` / `--ptr-y` kök değişkenleri, hareket
  azaltıldığında eğim tamamen kapanır.
- Her çizilebilir öge `pathLength="100"` taşır; CSS tek bir
  `stroke-dasharray:100` ile her parçayı eşit hızda çizer (satır içi stil yok).
- **Ana sayfada tek model:** pafta mobilyası (`.bp-sheet`) sahnede kalıcıdır,
  yalnızca makine değişir. Sektör değişince çıkan makinenin parçaları kendi
  yönlerine dağılıp söner, gelen makinenin parçaları aynı yönlerden toplanıp
  çizilir. Zamanlayıcı yoktur; iki geçiş aynı anda akar, bu yüzden tek bir
  makine yeniden yapılanıyormuş gibi okunur.
- Çözümler sayfasında her bölüm **kendi paftasını** taşır (dönüşüm yok),
  çizim scroll ile ilerler.
- Hareket azaltıldığında çizim tamamlanmış hâlde durur, tarama çizgisi çalışmaz.
- Etiketlerde uydurma ölçü yoktur: harf eksen adları (A, B, H, L, R, W, U),
  kesit işareti ve tik ölçeği kullanılır.

### Sabit ray hizası

Sektör dizininde sol ray artık ekranın üst kenarına yapışmıyor; içeriği
(başlık, not, model) dikeyde ortalanacak biçimde konumlanıyor, böylece model
listedeki satırların hizasında, yan yana duruyor. Ofis formülü
`max(barın altı + 24px, 50svh - 214px)`, yani kısa ekranlarda barın altına
düşmüyor.

### Sticky hizalama

Üst bar aşağı kaydırırken 64 pikselden 52 piksele daralıyor. Sticky öğeler
sabit `--nav-h` kullandığı için aralarında boşluk kalıyordu. Artık kayıtlı bir
`--nav-now` uzunluğu barın gerçek yüksekliğini izliyor ve tüm sticky ofsetler
(sektör çubuğu, sabit ray, hero dolgusu, tur dolgusu) onu kullanıyor; geçiş
barla aynı süreyle yumuşatılıyor.

### Metin kuralları (2026-07-31 turu)

Sayfalarda yalnızca ürünün ne yaptığını anlatan sade cümleler var. Şunlar
bilinçli olarak yok:

- kaydırma talimatı ve arayüz yönlendirmesi ("kaydırdıkça...", "üzerine gelin"),
- "ürün görünümü", "saha görünümü" gibi ekran tanıtımı dili,
- "tek platformda", "ürün deneyimi" gibi büyütülmüş ifadeler,
- panolarda kayıt taklidi yapan satırlar (takvim panelindeki durum listesi kalktı).

Ana sayfa hero'su tek cümlelik sade bir tanıtımdır; ayrıntı diğer sayfalarda
verilir. İletişim adresi `support.neryth@gmail.com`; e-posta bağlantısı
"taslak" değil, doğrudan e-posta olarak adlandırılır.

Çözümler sayfasında her bölüm yalnızca **kendi sektörünün fotoğrafını**
taşır. Önceki sürümdeki ikinci "bağlam" fotoğrafı, başka bir sektörün
görselini farklı bir başlıkla gösterdiği için tamamen kaldırıldı.

## 7. Uyulan üretim kısıtları

Bunlar tercih değil; ihlali build'i ya da testi kırar.

- HTML'de `style="..."` **yok**, `<style>` **yok**, satır içi script **yok**.
- JS'te `createElement`, `innerHTML`, `console.*`, `fetch`, `localStorage` **yok**.
- `main` metninde yüzde ve `AB-1234` kalıbı **yok** (uydurma metrik yasak).
- "demo / synthetic / sentetik / temsilidir / örnek veri" **yok**.
- Görünür metinde ` - ` ve uzun tire **yok**; ayraç olarak `·`.
- "gerçek zamanlı", "denetime hazır", "24/7", "11 sektör", `API/RBAC/LLM` **yok**.
- `body { overflow-x: clip }` (hidden **değil**): hidden body'yi scroll
  container yapar ve tüm scroll timeline'larını dondurur.
- Sticky sahnelerde de `overflow: clip`; `hidden` sticky sabitlemeyi bozar.
- `aspect-ratio` kullanılan her `img`'de `height:auto` (aksi hâlde `height`
  attribute'u sunum ipucu olarak devreye girip görseli uzatır).

## 8. Doğrulama durumu

Bu anlık görüntünün üretildiği kaynak üzerinde `npm run quality:landing`:

```
test:landing:unit      179 pass / 0 fail
check:landing-release  yapısal doğrulama geçti
seo-check              PASS (14 sayfa, 14 sitemap URL)
performance-budget     PASS (HTML 8.2 KB, CSS 18.3 KB, JS 3.4 KB brotli)
playwright             132 passed
```

Ek olarak elle kontrol edilenler: mobil 390 px, `prefers-reduced-motion`,
JavaScript kapalı; her sayfada yatay taşma 0.

Legal rotalar (gizlilik, kullanım koşulları, çerez, güvenlik, DPA) onaylı
doküman gelmediği için **bilinçli olarak yayınlanmıyor**; bu yüzden çıktı
"preview" statüsünde ve release gate'i HOLD döner. Animasyon çalışmasıyla
ilgisi yoktur.

## 9. Bilinen sınırlar ve sıradaki adımlar

- Blueprint sahnesi telefonda gizli (hover yok). Otomatik döngü eklenebilir.
- Çözümler sayfasında "etrafında fotoğraflar" iki fotoğrafla sınırlı; daha
  fazlası yeni görsel onayı ve sayfa ağırlığı gerektirir.
- Efekt 37'nin tam ekran menü kısmı üretime alınmadı; mevcut çekmece
  davranışını erişilebilirlik testleri kilitliyor. İstenirse ayrı iş olarak.
- Bu klasör bir **anlık görüntüdür**. Kaynakta değişiklik yapılırsa
  `npm run build:landing` ile `landing_page/` yenilenir; bu klasör otomatik
  güncellenmez.

## 10. İlgili dokümanlar

- Plan ve karar kaydı: `docs/superpowers/plans/2026-07-30-landing-scroll-effects-all-pages.md`
- Efekt laboratuvarı (tek dosya deneme ortamı): `scripts/landing/preview-lab/hero-scroll-lab.html`
- Laboratuvar notları: `scripts/landing/preview-lab/PLAN.md`
