# Neryth Landing Page — Premium Video Kütüphanesi

**Amaç:** 15 sektör + 1 hero için ücretsiz, ticari kullanıma uygun, 1080p, 5–15 sn, premium hissiyat veren ve seamless loop olabilecek arka plan / mockup / kart videoları.

**Kapsam:** Üç kullanım senaryosu için organize edildi
1. **Hero** — tam ekran arka plan (dark overlay ile)
2. **Mockup loop** — ürün screenshot'ı içinde dönen kısa loop
3. **Sector card** — sektör kartı arka planı (subtle, dikkat dağıtmaz)

**Kaynak havuzu:** Pexels, Pixabay, Coverr, Mixkit — hepsi ticari kullanıma uygun, çoğu atıfsız.

---

## Lisans Özeti (hızlı referans)

| Platform | Lisans | Atıf | Notlar |
|---|---|---|---|
| Pexels | Pexels License | Gerekmez | Ticari kullanım serbest. Tavsiye edilen birincil kaynak. |
| Pixabay | Pixabay Content License | Gerekmez | Ticari serbest. Bazı klipler “Editorial Use Only” olabilir — indirmeden önce kontrol et. |
| Coverr | CC0 / Coverr License | Gerekmez | Ticari serbest. Genellikle zaten loop'a yakın çekilmiş. |
| Mixkit | Mixkit License | Gerekmez (çoğu) | Bazı kliplerde “Premium” etiketi var — o anda ücretsiz olabilir ama yeniden dağıtma kısıtı var. |

> **Kural:** Her indirmeden sonra klibin kendi sayfasındaki “License” bölümünü doğrula. Listelenen bir sayfa zaman içinde kaldırılabilir.

---

## Teknik Spesifikasyon (Neryth için hedef)

| Kullanım | Çözünürlük | Süre | Hedef Dosya Boyutu | Codec |
|---|---|---|---|---|
| Hero (desktop) | 1920×1080 | 10–15 sn loop | 1.5–3 MB | H.264 + WebM (VP9) yedek |
| Hero (mobil variant) | 960×540 (veya statik poster) | 8–12 sn | 400–800 KB | H.264 |
| Mockup içi loop | 1280×720 (crop) | 5–8 sn | 400 KB–1 MB | H.264 |
| Sector card arkası | 960×540 | 5–8 sn | 300–700 KB | H.264 |

**Autoplay kuralları (zorunlu):** `muted`, `playsinline`, `loop`, `preload="metadata"`, `poster` attribute her zaman olsun.

---

## Dosya Organizasyonu (öneri)

```
frontend/public/videos/
  hero/
    hero.mp4
    hero.webm
    hero-mobile.mp4
    hero-poster.jpg
  sectors/
    default/        (jenerik, fallback)
    maritime/
      bg.mp4        (sektör kartı arkası)
      bg.webm
      mockup.mp4    (screenshot içi)
      poster.jpg
    aviation/
    healthcare/
    manufacturing/
    facility/
    transportation/
    energy/
    telecom/
    agriculture/
    hospitality/
    education/
    retail/
    construction/
    water/
```

İsim konvansiyonu: küçük harf, tire ile ayır, sektör slug'ı V6 sector preset ID'leri ile birebir eşleşsin.

---

## 0) HERO — Default / Abstract Premium Tech

**Mood:** Koyu mavi–mor gradient, ağır molasses hızında partiküller veya geometrik çizgiler. Overlay sonrası metin net okunmalı.

**Öncelikli klipler:**
- [Digital Projection Of Abstract Geometrical Lines — Pexels](https://www.pexels.com/video/digital-projection-of-abstract-geometrical-lines-3129671/) — Loop'a en yakın, karanlık zemin, ideal hero.
- [Pexels — Abstract Loop koleksiyonu](https://www.pexels.com/search/videos/abstract%20loop/) — Hazır loop'lanmış klipler.
- [Pexels — Blue Abstract](https://www.pexels.com/search/videos/blue%20abstract/) — Marka rengine uygun varyasyonlar.
- [Pexels — Loop Dark Background](https://www.pexels.com/search/videos/loop%20dark%20background/) — Overlay'siz direkt kullanılabilir.
- [Mixkit — Abstract koleksiyonu](https://mixkit.co/free-stock-video/abstract/) — Watermarksız, loop'a uygun.

**Arama terimleri (fallback):** `abstract particles dark`, `data network glowing`, `geometric lines loop`, `cyber grid blue`, `tech background seamless`.

---

## 1) Maritime (Denizcilik)

**Mood:** Konteyner gemisi üst açı drone, liman vinci, okyanus geçişi. Kitschiy cruise değil — endüstriyel, ağır, düzenli.

**Öncelikli klipler:**
- [Drone Footage of Cargo Ship in a Port — Pexels (6595363)](https://www.pexels.com/video/a-drone-footage-of-cargo-ship-in-a-port-6595363/) — Çok güçlü drone geçişi, loop'a uygun orta bölüm.
- [Drone Footage of Cargo Ship with Containers — Pexels (14807919)](https://www.pexels.com/video/a-drone-footage-of-a-cargo-ship-with-containers-14807919/)
- [Drone Footage of Cargo Containers in a Port — Pexels (6618031)](https://www.pexels.com/video/drone-footage-of-cargo-containers-in-a-port-6618031/) — Mockup loop için ideal, sabit üst açı.
- [Cargo Container Ships In Port — Pexels (3840442)](https://www.pexels.com/video/cargo-container-ships-in-port-3840442/) (Tom Fisk — premium gözükür).
- [Aerial Footage Of Cargo Ship — Pexels (6857819)](https://www.pexels.com/video/aerial-footage-of-cargo-ship-6857819/) — Açık deniz, sakin loop.

**Arama terimleri:** `cargo ship aerial`, `container terminal drone`, `port crane`, `ship bridge navigation`.

---

## 2) Aviation (Havacılık)

**Mood:** Uçak kapısı bağlantısı, gün batımı pistte taxi, apron operasyonları. Uçuş sekansı yerine zemin operasyonu daha CMMS'ye uygun.

**Öncelikli klipler:**
- [Plane flying over a city at sunset — Pexels (18575743)](https://www.pexels.com/video/a-plane-flying-over-a-city-at-sunset-18575743/)
- [Mixkit — Airport koleksiyonu](https://mixkit.co/free-stock-video/airport/) — Bagaj bantları, apron, kuleye birkaç temiz klip.
- [Mixkit — Airplane koleksiyonu](https://mixkit.co/free-stock-video/airplane/)
- [Pexels — Airport Runway](https://www.pexels.com/search/videos/airport%20runway/) — 7.000+ klip, filtrelenebilir.
- [Pixabay — Airport Runway](https://pixabay.com/videos/search/airport%20runway/) — Pexels'te bulamazsan ikinci havuz.

**Arama terimleri:** `aircraft maintenance hangar`, `airport apron night`, `runway taxi golden hour`, `cockpit instruments`, `ground handling`.

**Uyarı:** Aviation klibinde görünür bir havayolu logosu varsa hero'dan kaçın — marka ipucu vermeyen açılar tercih et.

---

## 3) Healthcare (Sağlık)

**Mood:** Temiz, modern, soğuk tonlar. Ameliyathane veya MR/ekipman; koridorlarda personel yerine teknoloji vurgusu.

**Öncelikli klipler:**
- [Hospital with Modern Equipment Use on Patients — Pexels (3197634)](https://www.pexels.com/video/a-hospital-with-modern-equipment-use-on-patients-3197634/) — Ameliyathane, premium ekipman açısı.
- [Medical Workers Walking in the Hallway — Pexels (8381712)](https://www.pexels.com/video/medical-workers-walking-in-the-hallway-8381712/) — Card arkası için ideal.
- [Empty Hospital Hallway — Pexels (5203511)](https://www.pexels.com/video/an-empty-hospital-hallway-5203511/) — Mockup loop için stabil.
- [Pexels — Healthcare Technology](https://www.pexels.com/search/videos/healthcare%20technology/)
- [Pexels — Hospital Corridor](https://www.pexels.com/search/videos/hospital%20corridor/)

**Arama terimleri:** `modern hospital equipment`, `mri scan room`, `surgical robot`, `medical device close up`, `nurse station screen`.

**Gizlilik uyarısı:** Hasta yüzü görünen klip kullanma — yasal risk.

---

## 4) Manufacturing (Üretim)

**Mood:** Kollu robot, CNC, montaj hattı. Işık kıvılcımları ve narin otomasyon premium verir.

**Öncelikli klipler:**
- [Assembly Line — Pexels (852388)](https://www.pexels.com/video/assembly-line-852388/) — Klasik endüstriyel loop.
- [Automated Car Factory — Pexels (6450803)](https://www.pexels.com/video/automated-car-factory-6450803/) — Robotik kollar, en premium çekim.
- [Pexels — Factory Assembly Line](https://www.pexels.com/search/videos/factory%20assembly%20line/) — 18.000+ klip.
- [Pexels — Assembly Line](https://www.pexels.com/search/videos/assembly%20line/)

**Arama terimleri:** `robotic arm factory`, `cnc machining`, `industrial robot welding`, `automotive assembly`, `bottling line`.

---

## 5) Facility Management (Bina Yönetimi)

**Mood:** Cam–çelik gökdelen, modern lobi, açılır kapanır kat camları. Hizmet sektörüne “prestij” hissi katar.

**Öncelikli klipler:**
- [Aerial Shot of a Modern Building — Pexels (2386459)](https://www.pexels.com/video/aerial-shot-of-a-modern-building-2386459/) — Hero için güçlü.
- [Two Modern Buildings with Glass Exterior — Pexels (2314024)](https://www.pexels.com/video/two-modern-buildings-with-glass-exterior-2314024/)
- [Glass Panel Windows on a Building Exterior — Pexels (3586173)](https://www.pexels.com/video/glass-panel-windows-on-a-building-exterior-3586173/) — Timelapse, premium.
- [Exterior Design of an Office Building — Pexels (6775059)](https://www.pexels.com/video/exterior-design-of-an-office-building-6775059/)
- [Aerial View of a Tall Building — Pexels (1388449)](https://www.pexels.com/video/an-aerial-view-of-a-tall-building-1388449/) — Gece, neon hatları.

**Arama terimleri:** `glass skyscraper aerial`, `hvac rooftop`, `building lobby modern`, `elevator bank`, `facility corridor night`.

---

## 6) Transportation (Ulaşım / Lojistik)

**Mood:** Drone otoyol üzerinde TIR konvoyu, depo forklift, kargo elleçleme. Hareket hissi önemli.

**Öncelikli klipler:**
- [Aerial View of a Truck in a Warehouse — Pexels (20654636)](https://www.pexels.com/video/aerial-view-of-a-truck-in-a-warehouse-20654636/)
- [Pexels — Truck videos](https://www.pexels.com/search/videos/truck/) — 8.600+ klip.
- [Pexels — Logistics](https://www.pexels.com/search/videos/logistics/) — 9.700+ klip.
- [Coverr — Truck koleksiyonu](https://coverr.co/stock-video-footage/truck) — Zaten loop'a yakın çekilmiş.
- [Mixkit — Freight Truck](https://mixkit.co/free-stock-video/freight-truck/)

**Arama terimleri:** `highway aerial trucks`, `warehouse forklift`, `semi truck night highway`, `loading dock operation`, `logistics hub`.

---

## 7) Energy (Enerji)

**Mood:** Rüzgâr türbinleri bulutların üstünde, güneş tarlası refleksi, trafo merkezi. Temiz enerji premium'u.

**Öncelikli klipler:**
- [Wind Turbine, Wind Energy — Pixabay (236183)](https://pixabay.com/videos/wind-turbine-wind-energy-236183/) — 4K, slow-mo, loop'a çok uygun.
- [Pixabay — Wind Turbines koleksiyonu](https://pixabay.com/videos/search/wind%20turbines/) — 4.700+ klip.
- [Pixabay — Wind Energy](https://pixabay.com/videos/search/wind%20energy/)
- [Pexels — Wind Turbine](https://www.pexels.com/search/videos/wind%20turbine/)

**Arama terimleri:** `solar farm aerial sunset`, `power plant cooling tower`, `wind turbine close up`, `transmission tower sunset`, `oil refinery night`.

**Not:** Fosil yakıt öne çıkan bir klip (bacalardan duman) seçmeyin — sürdürülebilirlik mesajını kırar.

---

## 8) Telecommunications (Telekom)

**Mood:** Sunucu odası mavi LED'leri, uzun veri merkezi koridoru, gece kule silueti.

**Öncelikli arama sayfaları (direkt klip sayfası eşleşmesi zayıf, koleksiyondan seç):**
- [Pexels — Data Center](https://www.pexels.com/search/videos/data%20center/)
- [Pexels — Server Room](https://www.pexels.com/search/videos/server%20room/)
- [Pexels — Cell Tower](https://www.pexels.com/search/videos/cell%20tower/)
- [Pexels — 5G](https://www.pexels.com/search/videos/5g/)

**Arama terimleri:** `server rack led`, `data center aisle`, `fiber optic light`, `cell tower sunset`, `network switch close up`.

**İpucu:** En premium görünenler genelde “server room blue led walkthrough” tipi klipler — loop için ilk ve son kareyi kırpıp crossfade yapmak gerekir (FFmpeg bölümüne bak).

---

## 9) Agriculture (Tarım)

**Mood:** Drone ekin tarlası geçişi, altın saatte hasat, modern tarım makineleri.

**Öncelikli klipler:**
- [Drone Footage of Tractor Harvesting Crops — Pexels (10776622)](https://www.pexels.com/video/drone-footage-of-a-tractor-harvesting-crops-10776622/) — Premium hissiyat, hero'ya uygun.
- [Drone View of Tractor in Farm Field — Pexels (15365299)](https://www.pexels.com/video/drone-view-of-a-tractor-in-a-farm-field-15365299/)
- [Tractor on the Farm — Pexels (4404131)](https://www.pexels.com/video/a-tractor-on-the-farm-4404131/)
- [Pixabay — Drone Farm](https://pixabay.com/videos/search/drone%20farm/) — 4.400+ klip.
- [Pixabay — Agriculture Drone](https://pixabay.com/videos/search/agriculture%20drone/)
- [Mixkit — Farm](https://mixkit.co/free-stock-video/farm/)

**Arama terimleri:** `drone wheat field sunset`, `irrigation system sunrise`, `greenhouse modern`, `combine harvester aerial`, `vineyard drone`.

---

## 10) Hospitality (Otelcilik)

**Mood:** Lüks otel lobisi, infinity havuz, avize altında zarif hareket.

**Öncelikli arama sayfaları:**
- [Pexels — Luxury Hotel](https://www.pexels.com/search/videos/luxury%20hotel/) — 10.000+ klip.
- [Pexels — Hotel Lobby](https://www.pexels.com/search/videos/hotel%20lobby/) — 3.000+ klip, en uygun olanları burada.
- [Pexels — Hotel Room](https://www.pexels.com/search/videos/hotel%20room/)
- [Mixkit — Hotel](https://mixkit.co/free-stock-video/hotel/)

**Arama terimleri:** `luxury hotel lobby`, `resort pool sunset`, `hotel corridor walk`, `chandelier slow motion`, `spa minimal`.

---

## 11) Education (Eğitim)

**Mood:** Modern kampüs mimarisi, kütüphane okuma salonu, amfide derin odak bokehli kareler.

**Öncelikli klipler:**
- [Modern Library Interior with Visitors — Pexels (36924737)](https://www.pexels.com/video/modern-library-interior-with-visitors-36924737/) — Hero için güçlü.
- [Friends Going Inside the University Campus — Pexels (7969484)](https://www.pexels.com/video/friends-going-inside-the-university-campus-7969484/)
- [Pexels — College Campus](https://www.pexels.com/search/videos/college%20campus/)
- [Pexels — University](https://www.pexels.com/search/videos/university/)
- [Pixabay — University](https://pixabay.com/videos/search/university/)

**Arama terimleri:** `modern library reading`, `campus courtyard aerial`, `lecture hall wide`, `science laboratory university`, `graduation ceremony drone`.

---

## 12) Retail (Perakende)

**Mood:** Parıltılı AVM, yürüyen merdivenler, butik mağaza iç aydınlatması.

**Öncelikli klipler:**
- [Modern Shopping Mall — Pexels (2252824)](https://www.pexels.com/video/a-modern-shopping-mall-2252824/) — Hero için ideal geniş açı.
- [Interior Design of a Shopping Mall — Pexels (5408310)](https://www.pexels.com/video/the-interior-design-of-a-shopping-mall-5408310/)
- [High Angle View of Crowded Shopping Mall — Pexels (15007111)](https://www.pexels.com/video/high-angle-view-of-a-crowded-shopping-mall-15007111/)
- [People Shopping Inside a Mall — Pexels (4750083)](https://www.pexels.com/video/people-shopping-inside-a-mall-4750083/)
- [Video of a Shopping Mall — Pexels (5764594)](https://www.pexels.com/video/video-of-a-shopping-mall-5764594/)

**Arama terimleri:** `shopping mall escalator`, `boutique store interior`, `retail display lighting`, `checkout pos modern`, `mall atrium daylight`.

---

## 13) Construction (İnşaat)

**Mood:** Kule vinçleri, drone inşaat sahası, timelapse gökdelen çıkışı.

**Öncelikli klipler:**
- [Time Lapse Video of a Construction Site — Pexels (5674342)](https://www.pexels.com/video/time-lapse-video-of-a-construction-site-5674342/) — En güçlü, hero'ya uygun.
- [Time Lapse of Buildings Under Construction — Pexels (7025003)](https://www.pexels.com/video/time-lapse-video-of-buildings-under-construction-7025003/)
- [Time Lapse of Construction in City — Pexels (8598739)](https://www.pexels.com/video/time-lapse-of-construction-in-city-8598739/)
- [Construction Site Time-Lapse — Pexels (5567709)](https://www.pexels.com/video/construction-site-time-lapse-5567709/)
- [Time Lapse of Construction Site — Pexels (10202777)](https://www.pexels.com/video/time-lapse-of-construction-site-10202777/)
- [Time Lapse Footage of a Construction Site — Pexels (5348779)](https://www.pexels.com/video/time-lapse-footage-of-a-construction-site-5348779/)

**Arama terimleri:** `tower crane drone`, `highrise construction timelapse`, `steel frame welding`, `site inspection engineer`, `concrete pouring aerial`.

---

## 14) Water & Wastewater (Su / Atıksu)

**Mood:** Arıtma tesisi havuzları, endüstriyel boru galerisi, gökyüzünden simetri.

**Öncelikli klipler:**
- [Aerial View of Industrial Plant Near River — Pexels (31025207)](https://www.pexels.com/video/aerial-view-of-industrial-plant-near-river-31025207/)
- [Aerial Shot of Industrial Plant — Pexels (5092302)](https://www.pexels.com/video/aerial-shot-of-an-industrial-plant-5092302/)
- [Aerial View of Industrial Plant Complex — Pexels (30282139)](https://www.pexels.com/video/aerial-view-of-industrial-plant-complex-30282139/)
- [Pexels — Water Treatment](https://www.pexels.com/search/videos/water%20treatment/)

**Arama terimleri:** `water treatment plant aerial`, `desalination pipe`, `reservoir dam`, `pump station interior`, `wastewater pond drone`.

---

## Klibi Web İçin Optimize Etme — FFmpeg Reçeteleri

Pexels/Pixabay klipleri genelde 50–200 MB 4K iner. Landing'e koymadan önce mutlaka küçült.

**1) MP4 — H.264, hero (1080p, 15 sn, 2-3 MB hedef):**
```bash
ffmpeg -i input.mp4 \
  -ss 00:00:02 -t 00:00:12 \
  -vf "scale=1920:1080:force_original_aspect_ratio=increase,crop=1920:1080" \
  -c:v libx264 -preset slow -crf 28 -profile:v main -pix_fmt yuv420p \
  -movflags +faststart -an hero.mp4
```

**2) WebM — VP9 yedek (Safari dışı tarayıcılarda %30 daha küçük):**
```bash
ffmpeg -i hero.mp4 -c:v libvpx-vp9 -b:v 0 -crf 34 -row-mt 1 -an hero.webm
```

**3) Mobil variant (540p, küçük):**
```bash
ffmpeg -i input.mp4 -ss 00:00:02 -t 00:00:08 \
  -vf "scale=960:540" \
  -c:v libx264 -preset slow -crf 30 -pix_fmt yuv420p \
  -movflags +faststart -an hero-mobile.mp4
```

**4) Poster frame (her video için zorunlu):**
```bash
ffmpeg -i hero.mp4 -ss 00:00:01 -frames:v 1 -q:v 3 hero-poster.jpg
```

**5) Seamless loop — crossfade (klibin sonunu başına eritir):**
```bash
# Girdi klibi 10 sn, son 1 sn'yi ilk 1 sn'ye eritip loop dikişini gizle
ffmpeg -i input.mp4 -filter_complex \
  "[0:v]split[main][tail]; \
   [tail]trim=start=9:end=10,setpts=PTS-STARTPTS[tail_clip]; \
   [main]trim=end=9,setpts=PTS-STARTPTS[main_clip]; \
   [main_clip][tail_clip]xfade=transition=fade:duration=1:offset=8" \
  -c:v libx264 -preset slow -crf 28 -pix_fmt yuv420p -an looped.mp4
```

**Toplu işlem (tüm sector klasörü için):**
```bash
for f in frontend/public/videos/sectors/*/raw.mp4; do
  dir=$(dirname "$f")
  ffmpeg -y -i "$f" -t 8 -vf "scale=1280:720" \
    -c:v libx264 -preset slow -crf 30 -pix_fmt yuv420p \
    -movflags +faststart -an "$dir/mockup.mp4"
  ffmpeg -y -i "$dir/mockup.mp4" -ss 00:00:01 -frames:v 1 "$dir/poster.jpg"
done
```

---

## Landing'de Kullanım — HTML/CSS Şablonu

**Hero arka plan + dark overlay:**
```tsx
<section className="relative h-screen overflow-hidden">
  <video
    className="absolute inset-0 h-full w-full object-cover"
    autoPlay
    muted
    loop
    playsInline
    preload="metadata"
    poster="/videos/hero/hero-poster.jpg"
  >
    <source src="/videos/hero/hero.webm" type="video/webm" />
    <source src="/videos/hero/hero.mp4" type="video/mp4" />
  </video>
  {/* Dark overlay — text okunabilirliği */}
  <div className="absolute inset-0 bg-gradient-to-b from-slate-950/70 via-slate-950/50 to-slate-950/90" />
  <div className="relative z-10 flex h-full items-center justify-center text-center text-white">
    {/* ...hero content */}
  </div>
</section>
```

**Mockup içi loop (screenshot üstüne bindirilen mini video):**
```tsx
<div className="relative aspect-video overflow-hidden rounded-xl shadow-2xl">
  <img src="/images/screenshots/dashboard.png" alt="" className="absolute inset-0" />
  {/* Screenshot'taki "live chart" alanının tam üstüne konumlandır */}
  <video
    className="absolute left-[12%] top-[24%] h-[40%] w-[60%] object-cover"
    autoPlay muted loop playsInline preload="metadata"
    poster="/videos/sectors/manufacturing/poster.jpg"
  >
    <source src="/videos/sectors/manufacturing/mockup.webm" type="video/webm" />
    <source src="/videos/sectors/manufacturing/mockup.mp4" type="video/mp4" />
  </video>
</div>
```

**Sector card arkası (subtle, overlay'li):**
```tsx
<article className="group relative overflow-hidden rounded-2xl">
  <video
    className="absolute inset-0 h-full w-full object-cover opacity-40 transition-opacity group-hover:opacity-70"
    autoPlay muted loop playsInline preload="metadata"
    poster={`/videos/sectors/${slug}/poster.jpg`}
  >
    <source src={`/videos/sectors/${slug}/bg.webm`} type="video/webm" />
    <source src={`/videos/sectors/${slug}/bg.mp4`} type="video/mp4" />
  </video>
  <div className="absolute inset-0 bg-gradient-to-t from-slate-950 via-slate-950/60 to-transparent" />
  <div className="relative p-6 text-white">{/* kart içeriği */}</div>
</article>
```

---

## Performans ve Erişilebilirlik Notları

- **`prefers-reduced-motion`:** Kullanıcı azaltılmış hareket tercih ettiyse videoyu yükleme, poster'ı göster:
  ```css
  @media (prefers-reduced-motion: reduce) {
    video { display: none; }
    .hero-poster { display: block; }
  }
  ```
- **IntersectionObserver:** Kart videolarını sadece görünür olduğunda oynat, görünmezken duraklat (mobilde pil ve bant genişliği kritik).
- **Bant genişliği:** Hero için `<source media="(max-width: 768px)">` ile mobil variantını sun. Toplam hero yükü `<3 MB` hedef.
- **Autoplay engeli:** `muted` olmadan autoplay çalışmaz; tüm videolarda `muted` zorunlu.
- **`object-fit: cover`** ile aspect ratio esnek — hero farklı ekranlarda crop'lanır, bu normal.

---

## Seçim Kriteri Checklist (klibi kabul etmeden önce)

- [ ] Klipte insan yüzü net görünüyor mu? (hospital/retail için gizlilik riski — tercihen hayır)
- [ ] Görünür marka / logo var mı? (sil veya başka klip seç)
- [ ] Hareket hızı overlay + metni rahatsız ediyor mu? (yavaş + geniş hareket iyi)
- [ ] İlk ve son kare benzer mi? (seamless loop için kritik; değilse crossfade gerekir)
- [ ] Ses efektine bağlı mı? (muted'de de tatmin edici olmalı — çoğu stok klip bu kritere uyar)
- [ ] Dosya 30 MB altına iner mi? (FFmpeg reçetesi ile genelde evet)
- [ ] Lisans sayfasında “free for commercial use, no attribution” yazıyor mu?

---

## Tavsiye Edilen Akış

1. Her sektör için 2–3 klip seç, `public/videos/sectors/{slug}/raw.mp4` olarak indir.
2. Yukarıdaki toplu FFmpeg script'i ile `mockup.mp4` + `poster.jpg` üret.
3. A/B test: Sektör sayfasında iki klibi hafta bazında rotate et, scroll-depth ve CTA click'e bak.
4. Final seçimler üzerinden `.webm` yedek üret ve `preload="metadata"` ile yayına al.
5. Lighthouse Performance skorunu >85 tut — hero videosu 2.5 MB'ı geçmesin.
