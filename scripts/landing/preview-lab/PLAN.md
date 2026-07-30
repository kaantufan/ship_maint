# Hero Scroll Lab — Plan (2026-07-30)

Kaynak: https://prismic.io/blog/css-scroll-effects (efekt no. 7, 16, 27, 28, 29, 35, 37)
Hedef: v6.1 landing hero'sunu bu 7 scroll efektiyle yeniden kurgulayan **yerel preview**.

## Neden ayrı dosya

`scripts/landing/v61-source/**` üretim build girdisi ve `source-check.mjs` +
`release-check.mjs` + `performance-budget.mjs` tarafından denetleniyor. Deneysel
hero buraya konursa gate'ler kırılır. Bu yüzden preview build ağacının dışında:

```
scripts/landing/preview-lab/hero-scroll-lab.html   (tek dosya, inline CSS + JS)
```

Görsel/font varlıkları `../v61-source/assets/**` üzerinden relative okunuyor —
kopya yok. Beğenilirse efektler tek tek `assets/css/v6.css` + `pages/home.html`
içine port edilir.

## Ortak teknik omurga (tüm efektler aynı motoru kullanır)

Tek bir "sürücü" (driver) deseni:

```css
@property --p { syntax:'<number>'; inherits:true; initial-value:0 }
@keyframes drive-p { to { --p: 1 } }

.scene {                       /* sahne kökü 0 → 1 ilerleme yayar */
  view-timeline-name: --s1;
  animation: drive-p linear both;
  animation-timeline: --s1;
  animation-range: contain 0% contain 100%;   /* sticky sahneler */
}
```

- Tüm görsel değerler `calc()` ile `var(--p)`'den türetilir → tek timeline,
  onlarca katman, ek JS yok.
- Kart içi kademeli (stagger) hareket: `--c` (kart yerel ilerlemesi) +
  `clamp()` ile pencereleme.
- **Fallback**: `@supports not (animation-timeline: view())` → rAF döngüsü aynı
  `--p` / `--c` değerlerini `style.setProperty` ile yazar. CSS matematiği
  değişmez, Safari/Firefox eski sürümlerde de birebir çalışır.
- `prefers-reduced-motion: reduce` → tüm sahneler bitmiş (p=1) durumda statik.
- `--dir` (+1 aşağı / −1 yukarı) `:root` üzerinde JS ile yazılır; sadece 27
  numaralı "inverted" efekt bunu kullanır.

## Sahne haritası

| # | Efekt (Prismic no) | Neryth kurgusu | Teknik |
|---|---|---|---|
| 00 | **37 — Full-screen navigation bar** | Yön duyarlı ince üst bar; MENÜ → tam ekran overlay, kademeli link girişi, hareketli foto düzlemi, içinde yatay filmstrip | `scroll(root)` progress, `clip-path` circle, `scroll(self inline)`, yön tespiti |
| 01 | **16 — 3D spatial scroll zoom** | Hero: "Bakım operasyonu, sektörünüze göre şekillenir." 5 katmanlı derinlik, kamera sahaya girer | `perspective`, `translateZ(calc(...))`, sticky 320vh sahne |
| 02 | **7 — Sticky section layout** | Sol sticky sektör rayı + sağda 11 sektör kaydı, arkada parallax foto | `position:sticky`, parallax `translate3d`, IntersectionObserver aktif işaret |
| 03 | **29 — Subgrid scroll animation** ⭐ | Sektör kartı duvarı: görsel / kicker / başlık / meta satırları kartlar arasında hizalı; her kart scroll ile açılır. **Subgrid aç/kapa anahtarı** ile farkı canlı gösterir | `grid-template-rows: subgrid`, kart başına `view()` + `animation-range` kademesi, `clip-path` reveal |
| 04 | **27 — Inverted reveal scroller** | Görseller scroll yönünün *tersine* kayarak açılır; satırlar maskeyle çıkar, sayaç geri sayar | `clip-path: inset()` × `--c`, `--dir` çarpanı |
| 05 | **28 — Slider transitions** | Dikey scroll'un sürüklediği yatay slider: Planlama / Saha / Görünürlük / Karar; karşı-parallax görsel + blur→net başlık | sticky + `translateX(calc(var(--p)*...))`, mobilde `scroll-snap` |
| 06 | **35 — Eye scroll** | "Operasyon gözü": teknik apertür, iris scroll ile döner, pupil takip eder, uçlarda kırpma; bölüm arka planı kâğıt → mürekkep geçer | `rotate(calc(--p*deg))`, `color-mix(in oklab, ...)` arka plan |
| 07 | — | Kapanış CTA + efekt künyesi (hangi sahne hangi numara) → geri bildirim kolaylığı | — |

## Değerlendirme yardımcıları (sağ altta panel)

- `Hareket: aç/kapa`
- `Subgrid: aç/kapa` (03 için)
- `Sınırları göster` — sahne çerçeveleri + aktif `--p` değeri HUD'da
- Sol altta `01 / 07 · efekt adı` + global scroll ilerleme çemberi

## Nasıl açılır

```bash
cd /Users/kaantufan/Desktop/neryth/scripts/landing && python3 -m http.server 8477 --bind 127.0.0.1
```

- Native scroll-driven animation: <http://localhost:8477/preview-lab/hero-scroll-lab.html>
- JS fallback'i zorla (Safari/Firefox davranışını görmek için):
  aynı adrese `?fallback=1` ekleyin. Sağ alttaki `SDA:` düğmesi hangi yolun
  çalıştığını söyler.

## Uygulandı — durum (2026-07-30)

Yedi efekt de çalışıyor, Chrome'da native `view()` / `scroll(root)` timeline'ları
ile; console temiz. Yol boyunca çıkan ve düzeltilen gerçek hatalar:

| Sorun | Neden | Çözüm |
|---|---|---|
| Tüm `view()` timeline'ları donuk (p her zaman 0) | `body{overflow-x:hidden}` body'yi scroll container yapıyor | `overflow-x:clip` (scroll container oluşturmaz) |
| Slider hiç görünmüyor | `translateX(%)` track'in **kendi** genişliğine göre; 400% track'te `-300%` ekranı terk ediyor | `-75%` (3 slayt = track'in 3/4'ü) |
| Script sessizce ölüyor (ray işaretleri, menü kurulmuyor) | `frame()` HUD sabitlerinden önce çağrılıyor → TDZ `ReferenceError` | ilk çizim IIFE sonuna taşındı |
| Tam ekran menüde kapat düğmesi ekran dışında | yatay şeridin içerik genişliği grid sütununu şişiriyor | `minmax(0,1fr)` + `min-width:0` |
| Göz sahnesinde metin kayboluyor | kâğıt→mürekkep geçişinin ortasında metin ve zemin aynı tona geliyor | metin koyu plakaya alındı; plaka alfası `--mix` ile söner |
| Subgrid notu kelime kelime dizilmiş | flex container'da her `<code>` ayrı flex item | `grid-template-columns:auto 1fr` + tek `<span>` |
| Hero başlığı kartların arasında okunmuyor | 3D düzlemler metnin üstünde | düzlemler dışa açıldı + başlık arkasına kâğıt scrim |

Ek olarak: sahne 01 artık 11 sektör düzlemiyle sürekli akış, orta scroll'da ayrı
bir başlık katmanı; sahne 03'te kartlara farklı en-boy oranı verildi — subgrid
anahtarı kapatıldığında görsel yükseklikleri ve başlık hattı görünür biçimde
dağılıyor (efektin ispatı).

## Sonraki adım

Beğenilen efektler numarayla seçilir, sadece onlar `assets/css/v6.css` +
`pages/home.html` içine taşınır. Taşırken dikkat: `body{overflow-x:clip}`
değişikliği v6.css'te de gerekir, aksi halde hiçbir scroll timeline çalışmaz.
Üretim tarafında `npm run quality:landing` gate'i çalıştırılmalı.
