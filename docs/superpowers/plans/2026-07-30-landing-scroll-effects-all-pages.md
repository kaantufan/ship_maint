# Landing v6.1 — Scroll efektleri + animasyonlu pano widget'ları (tüm sayfalar)

Tarih: 2026-07-30 · Kaynak: preview `scripts/landing/preview-lab/hero-scroll-lab.html`
Hedef: 7 efektin (Prismic 7, 16, 27, 28, 29, 35, 37) yedi üretim sayfasına
sayfa mantığına göre dağıtılması + şematik animasyonlu pano widget'ları.

## 0. Değişmez kısıtlar (gate'lerden çıkarıldı)

Bunlar tercih değil; ihlali build'i veya testi kırar.

| Kısıt | Kaynak | Sonuç |
|---|---|---|
| `style="..."` attribute YASAK | `release-check.assertSafeHtml` + `public-site.spec` | per-element değişkenler `:nth-child()` / `[data-*]` seçicileriyle CSS'te |
| `<style>` bloğu YASAK, inline script YASAK | aynı | tüm CSS `assets/css/*.css`, tüm JS `assets/js/v6.js` |
| JS'te `createElement`, `innerHTML`, `console.*`, `fetch`, `setTimeout("str")` YASAK | `assertSafeExecutableText` | işaretler/tick'ler HTML'de authored |
| `main` metninde `%` ve `AB-1234` kalıbı YASAK | `public-site.spec:90` | pano widget'larında **sayı/yüzde yok**, sadece şematik biçim |
| "demo / synthetic / sentetik / temsilidir / örnek veri / sample data" YASAK | `release-check` marketing+disclosure listeleri | widget'lar veri taklidi etmez, açıklama etiketi de kullanmaz |
| Görünür metinde ` - ` ve `–`/`—` YASAK | `forbiddenHtmlProsePunctuation` | ayraç olarak `·` veya virgül |
| "gerçek zamanlı", "denetime hazır", "24/7", "11 sektör", "6 rol", `API/RBAC/LLM…` YASAK | `forbiddenText`, `forbiddenHtmlDisclosure` | mevcut dil korunur |
| reduced-motion'da `[data-rv]` görünür + `getAnimations()` içinde >50ms süren çalışan animasyon **0** | `motion.spec` | tüm yeni animasyonlar `@media (prefers-reduced-motion: reduce)` altında `animation:none` |
| yatay taşma yok (320…1920) | `visual.spec`, `public-site.spec` | `overflow-x:clip`, sticky sahnelerde `overflow:hidden` |
| `main > section` sayısı fiyatlandırmada 2 | `public-site.spec:96` | pricing'e yeni section eklenmez, efekt mevcut section içinde |
| `[data-product-area]`: home 3, product 4 · `.sector` ve `.sector h2`: 11 | `public-site.spec` | sayılar korunur, yeni içerik ayrı sınıflarla |
| `.band-photo img[src*="hero."]` 1500×837 görünür, `.hero h1` viewport içinde | `visual.spec` | hero yeniden kurgulanırken h1 katlanmaz |
| CSS toplam ≤ 35 KB brotli (şu an 9.9), JS ≤ 50 (2.3), HTML/sayfa ≤ 30 (4.3) | `performance-budget` | rahat |
| home ilk viewport ≤ 750 KB raw (şu an 500 KB) | aynı | **home'a yeni fotoğraf eklenmez**; derinlik düzlemleri mevcut 3 görsel + CSS panolar |

## 1. Ortak altyapı

**Yeni dosya `assets/css/motion.css`** (her sayfanın `styles` dizisine eklenir):

- `@property --p / --c` sürücüleri + `@keyframes drive-p / drive-c`
- `[data-drive="contain|cover|root"]`, `[data-card]`, `[data-stagger]` timeline eşlemeleri
- 7 efektin sınıfları (`sd-depth`, `sd-sticky`, `sd-wall`, `sd-inv`, `sd-slider`, `sd-eye`, `sd-bar`)
- pano widget kitaplığı (`dash-*`)
- tek `@media (prefers-reduced-motion: reduce)` blokta hepsinin kapatılması

**`v6.css`**: `body{overflow-x:hidden}` → `overflow-x:clip`. `hidden` body'yi scroll
container yaptığı için `view()` timeline'ları donuyor (preview'da bu hata bulundu).

**`v6.js`**: mevcut IIFE'ye üç ek — yön tespiti (`data-dir`), native SDA yoksa
`--p/--c` yazan rAF sürücüsü, `data-anim="off"` ve reduced-motion kısa devresi.
DOM üretimi yok.

**Pano widget kuralları** (bug ve çakışma önlemi):
`aria-hidden="true"`, `pointer-events:none`, sabit `aspect-ratio`, `contain:content`,
`overflow:hidden`, fotoğrafın üstüne bindirme yok, sonsuz animasyon yok (hepsi
scroll timeline'ına bağlı), `will-change` yalnız dönüşen çocukta.

## 2. Sayfa · efekt dağılımı

| Sayfa | Efektler | Pano widget'ı |
|---|---|---|
| **home** `/tr/` | **16** derinlikli hero (3 mevcut görsel + 2 CSS pano düzlemi), **7** sticky sektör dizini, **29** subgrid değer ızgarası, **37** yön duyarlı bar | hero'da plan ızgarası; ürün alanları satırında 3 widget (takvim, kontrol listesi, durum halkası) |
| **product** `/tr/urun/` | **28** dikey scroll ile yatay ürün turu, **27** ters açılım (band + modül satırları), **37** | tur içinde 4 pano: plan ızgarası, kontrol listesi, yük çubukları, akış rayı |
| **solutions** `/tr/cozumler/` | **7** sticky sektör indeksi (mevcut `.secnav` güçlendirilir), **27** 11 sektör görselinde dönüşümlü ters açılım, **16-lite** çerçevede derinlik | sektör kartında küçük durum halkası |
| **resources** `/tr/kaynaklar/` | **29** subgrid yol kartları, **27** başlık açılımı, **37** | 3 adımlı akış rayı |
| **about** `/tr/hakkimizda/` | **7** sticky ilkeler rayı, **27** ekip kartları, **35** kâğıt→mürekkep geçişi kapanışta | yok (insan sayfası) |
| **pricing** `/tr/fiyatlandirma/` | **35** açılan apertür hero içinde, **37** (yeni section YOK) | apertür içinde kapsam kadranı |
| **contact** `/tr/iletisim/` | **27** kanal kartları, **35** dinleyen apertür hero'da, **37** | yok (hızlı sayfa) |

Her efekt en az iki sayfada; home en yoğun. 37 küresel (nav + ilerleme çizgisi);
mevcut `#burger`/`#drawer` davranışına dokunulmaz (a11y testleri onu kilitliyor),
bu yüzden 37'nin "tam ekran menü" kısmı üretime taşınmaz, yalnız yön duyarlı
daralma + ilerleme çizgisi alınır.

## 2b. Uygulama sonrası: yol boyunca bulunan ve düzeltilen hatalar

| Hata | Belirti | Kök neden | Düzeltme |
|---|---|---|---|
| `overflow-x: hidden` (body) | tüm `view()` timeline'ları donuk | hidden body'yi scroll container yapar | `overflow-x: clip` |
| `overflow: hidden` (hero, sticky bölüm) | `position:sticky` sabitlenmiyor, sahne kayıp gidiyor | hidden yeni scroll container açar, sticky ona bağlanır | `overflow: clip` |
| Kısa hero + `contain` aralığı | **JS kapalıyken hero kopyası tamamen kayboluyordu** | viewporttan kısa bölümde `contain` scroll 0'dan önce biter, `--p` açılışta 1 olur | kopya koreografisi `html.js` + uzun sticky sahne kapısına bağlandı |
| Apertür açılışta kapalı | boş daire gibi görünüyordu | kırpma penceresi uçlarda (`p<.06`, `p>.94`) | sayfa ortasında tek kırpma yapan tepe fonksiyonu |
| Sabit ray yalnız ~260 px asılı kalıyordu | ray erken çözülüyordu | sticky menzili = alan yüksekliği − ray yüksekliği | `.sd-sticky .idx-row` satır ritmi genişletildi |
| Fotoğraf parallaksı metin altında | 11 satırlık dizinde kontrast düşüyordu | %9 fotoğraf yine de gürültü yapıyor | fotoğraf yerine çok soluk hat ızgarası (`.sd-weave`) |
| Pano halkası görünmüyordu | boş kart | `<span>` varsayılan `display:inline`, `aspect-ratio` yok sayıldı | `.dash__body`, `.dash-ring` blok yapıldı |
| Slider hiç ilerlemiyordu | yalnız ilk slayt | yüzdeli `translateX` track'in kendi genişliğine göre | 4 slayt için `-75%` |
| Sürüm sızıntısı | `test:landing:unit` kırmızı | motion.css başlığında "NERYTH v6.1" | başlık sürümsüz yazıldı |

## 3. Sıra

1. `motion.css` + `v6.css` + `v6.js` + `config.mjs` (altyapı)
2. home, product
3. solutions, resources, about, pricing, contact
4. Gate'ler: `test:landing:unit` → `build:landing` → `check:landing-release`
   → `seo-check` → `performance-budget` → Playwright (`test:landing`)
