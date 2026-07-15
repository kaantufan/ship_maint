# Neryth V7.6 Landing Page V6 — Teknik Web Audit

**Tarih:** 2026-07-14
**İncelenen kaynak:** `/tmp/neryth-landing-v6/v6` (`neryth landing page v6.zip`)
**Kapsam:** 12 HTML rota, 4 CSS, 4 JS, 14 JPEG, 2 SVG
**Karar:** **HOLD — bu paket değişmeden production'a alınmamalı.**

## 1. Yönetici özeti

V6 paketi görsel olarak düzenli bir statik site temeline sahip; 12 rotanın tamamı açılıyor, local link ve asset referansları çözülüyor, 360/390/768/1440 px renderlarında body seviyesinde yatay scroll gözlenmedi. Görsellerin çoğu lazy-load, JavaScript dosyaları sözdizimi açısından geçerli, reduced-motion için temel fallback var ve statik taramada API anahtarı, token, source map veya gerçek müşteri verisi bulunmadı.

Buna rağmen üç yayın engelleyici sınıf var:

1. **Canlı CSP ile paket uyumsuz.** `neryth.com` üzerindeki mevcut CSP inline scriptleri nonce olmadan, Google Fonts CSS'ini ve Google font dosyalarını engelliyor. Paket tüm sayfalarda nonce'suz inline bootstrap script kullanıyor; iletişim sayfasının submit handler'ı da inline. Aynı sunum katmanında yayınlanırsa dil/tema bootstrap'ı ve demo form davranışı bloklanacak, Google fontlar yüklenmeyecek.
2. **Formlar veri göndermeden başarı gösteriyor.** Demo formunda `action`, `method` ve alanlarda `name` yok; `novalidate` var. Yerel gerçek tarayıcı testinde ad/e-posta boşken “Alındı” başarı kutusu açıldı. Footer abonelik formu da hiçbir yere veri göndermeden butonu “Alındı” yapıyor. Bu, sessiz lead kaybıdır.
3. **Hukuki metinler yayın onayı almamış taslak sinyalleri taşıyor.** Public HTML içinde 10 adet hukuk/altyapı TODO yorumu var; tüzel kişilik, adres, subprocessors, SCC, hosting, yedekleme ve güvenlik kontrolü iddiaları artifact içinde doğrulanmış değil. KVKK sayfasındaki “European side · Kadıköy hub” ifadesi coğrafi olarak kendi içinde çelişkili. Bu metinler counsel ve gerçek production envanteriyle satır satır doğrulanmadan yayınlanmamalı.

Ek yüksek riskler: placeholder WhatsApp numarası, “Giriş” linkinin login yerine iletişime gitmesi, üç farklı/yanlış ürün domaini (`neryth.app`, `app.neryth.io`, canlıda `app.neryth.com`), origin doğrulaması olmayan production “Tweaks” edit protokolü, cookie policy ile gerçek localStorage kullanımı arasındaki fark, düşük renk kontrastı, eksik keyboard/drawer/tab davranışları ve kontrolsüz auto-advance animasyonları.

## 2. Metodoloji ve sınırlar

### Yapılan kontroller

- 12 HTML dosyasının DOM/semantic/meta/form/ID/link/fragment envanteri.
- Tüm local `href`, `src`, stylesheet ve script referanslarının dosya sisteminde çözüm kontrolü.
- 12 rota × 4 viewport = **48 gerçek browser renderı**:
  - 360 × 900
  - 390 × 900
  - 768 × 900
  - 1440 × 900
- Her renderda `documentElement.clientWidth/scrollWidth`, görünür viewport dışına taşan elemanlar, küçük interaktif hedefler, formlar ve görseller ölçüldü.
- Mobil drawer açma, `Escape`, body scroll lock ve boş demo formu gönderme senaryoları klavyeyle/DOM üzerinden test edildi.
- Deep-link hedefinin sabit nav ve sektör çubuğuyla çakışması ölçüldü.
- JS dosyaları `node --check` ile doğrulandı.
- JPEG boyut/format/dimension/progressive durumu ve WebP Q80 karşılaştırması ölçüldü.
- Secret/API/internal-host/source-map/debug/TODO taraması yapıldı.
- 2026-07-14 tarihinde `https://neryth.com/` response security header'ları canlıdan okundu.

### Sınırlar

- `npx` ortamda bulunmadığı için Playwright CLI/Lighthouse çalıştırılamadı. Browser denetimi Codex Browser'ın Playwright yüzeyiyle yapıldı.
- Bu raporda Lighthouse performance skoru veya throttled CPU/network trace yok; LCP/CLS/INP bölümü statik kod, runtime davranışı ve asset ölçümlerine dayalı risk analizidir.
- Formlar dış sisteme gönderilmedi; yalnızca local no-op davranışı test edildi.
- Hukuki iddiaların doğruluğu repo/zip'ten kesinleştirilemez; bunlar “yanlış” diye değil, **yayından önce doğrulanması gereken iddia** olarak işaretlendi.

## 3. Rota ve breakpoint kapsamı

| Rota | 360 | 390 | 768 | 1440 | Root yatay overflow | Not |
|---|---:|---:|---:|---:|---|---|
| `index.html` | ✓ | ✓ | ✓ | ✓ | Yok | Dekoratif bloblar hero içinde clip ediliyor |
| `urun.html` | ✓ | ✓ | ✓ | ✓ | Yok | 360 px sayfa yüksekliği yaklaşık 13.181 px |
| `cozumler.html` | ✓ | ✓ | ✓ | ✓ | Yok | Sektör navı kendi `overflow-x:auto` konteynerinde |
| `fiyatlandirma.html` | ✓ | ✓ | ✓ | ✓ | Yok | İçerik çok kısa ama layout kırılmıyor |
| `kaynaklar.html` | ✓ | ✓ | ✓ | ✓ | Yok | Newsletter CTA runtime-injected `#footEmail` hedefli |
| `hakkimizda.html` | ✓ | ✓ | ✓ | ✓ | Yok | Founder placeholder SVG'leri |
| `iletisim.html` | ✓ | ✓ | ✓ | ✓ | Yok | Form işlevsel değil; sahte başarı gösteriyor |
| `kvkk.html` | ✓ | ✓ | ✓ | ✓ | Yok | 360 px'de yaklaşık 9.426 px uzunluk |
| `kullanim-kosullari.html` | ✓ | ✓ | ✓ | ✓ | Yok | İngilizce içerik, `lang="tr"` |
| `cerez-politikasi.html` | ✓ | ✓ | ✓ | ✓ | Yok | Policy/runtime drift var |
| `guvenlik.html` | ✓ | ✓ | ✓ | ✓ | Yok | Doğrulanmamış operasyon iddiaları |
| `dpa.html` | ✓ | ✓ | ✓ | ✓ | Yok | İngilizce içerik, `lang="tr"` |

`body { overflow-x:hidden; }` root taşmalarını görsel olarak maskeleyebilir (`assets/css/v6.css:62-71`). Bu nedenle “overflow yok” sonucu yalnızca görünür/root scroll davranışıdır; CI'da overflow kaynaklarını element-bazlı taramak yine gereklidir.

## 4. Bulgular

### P0 — Yayın engelleyici

#### P0-01 — Paket mevcut canlı CSP altında kırılır

**Kanıt**

- Her sayfa Google Fonts'a dış stylesheet ister ve nonce'suz inline bootstrap script taşır; örnek: `index.html:9-14`, `iletisim.html:9-14`.
- İletişim submit handler'ı inline script: `iletisim.html:163-177`.
- Paket 157 adet inline `style` attribute içerir; `cozumler.html` tek başına 64 adet taşır.
- 2026-07-14 canlı header:

```text
content-security-policy:
  default-src 'self';
  script-src 'self' 'nonce-<request-unique>' https://static.cloudflareinsights.com;
  style-src 'self' 'unsafe-inline';
  font-src 'self';
  img-src 'self' data: blob:;
  connect-src 'self' https://cloudflareinsights.com;
  frame-src 'none'; object-src 'none'; base-uri 'self'; form-action 'self'
```

Bu politika:

- nonce'suz inline scriptleri bloklar,
- `fonts.googleapis.com` stylesheet'ini bloklar,
- `fonts.gstatic.com` fontlarını bloklar,
- inline style attribute'larını mevcut `unsafe-inline` nedeniyle çalıştırır.

**Etki**

- Dil/tema bootstrap'ında FOUC ve tercih gecikmesi.
- İletişim inline handler'ı çalışmaz.
- Tasarlanan font sistemi fallback fontlara düşer; satır kırımları ve layout değişir.
- CSP'yi gevşetip `'unsafe-inline'` script eklemek XSS yüzeyini büyütür ve doğru çözüm değildir.

**Öneri**

1. Head bootstrap'ını harici, hash'li bir `bootstrap.js` dosyasına taşı.
2. İletişim handler'ını harici form modülüne taşı.
3. Fontları self-host et; production'da yalnız kullanılan aile/weight/subset'leri yayınla.
4. CSP'yi gevşetme; nonce/hash veya tamamen external script yaklaşımını koru.
5. CI'da production CSP ile headless smoke test çalıştır.

#### P0-02 — Demo ve newsletter formları sessiz veri kaybı üretiyor

**Kanıt**

- Demo formunda `action` ve `method` yok, `novalidate` var: `iletisim.html:83`.
- Input/select/textarea alanlarında `name` yok: `iletisim.html:84-115`.
- Submit handler yalnız başarı sınıfı ekliyor: `iletisim.html:163-172`.
- Gerçek browser testinde zorunlu ad/e-posta alanları boşken `formOk.show === true` ve kutu `display:block` oldu.
- Footer formunda `action`, `method`, `name` yok ve `novalidate` var: `assets/js/chrome.js:92-98`; index kopyası `index.html:262-268`.
- Footer submit handler ağ isteği atmadan buton metnini değiştiriyor: `assets/js/v6.js:161-173`.

**Etki**

- Kullanıcı talebinin ulaştığını sanıyor; ekip lead'i hiç almıyor.
- Empty/invalid e-posta başarı olarak görünür.
- Retry, timeout, server error, offline, duplicate submit ve spam senaryosu yok.
- Başarı mesajında `role="status"`/`aria-live` yok; ekran okuyucu sonucu duymuyor.

**Öneri**

- Yayından önce gerçek same-origin endpoint ekle; alanlara `name`, `maxlength`, allowlist ve server-side validation koy.
- Native validation'ı gerekçesiz `novalidate` ile kapatma; custom doğrulama yapılacaksa erişilebilir hata özeti ve field-level error kullan.
- `idle → validating → submitting → success/error` state machine; timeout, abort, idempotency ve çift tıklama kilidi ekle.
- Anonymous endpoint için IP/tenant bağımsız rate limit, honeypot ve gerektiğinde privacy-preserving bot kontrolü kullan.
- Loglarda ad/e-posta/mesaj body’sini redakte et; retention policy ile eşleştir.
- Başarıyı yalnız 2xx server cevabından sonra göster.

#### P0-03 — Hukuki içerik doğrulanmamış taslak ve iç süreç sızıntısı taşıyor

**Kanıt**

- Public source içinde **10 TODO**:
  - cookie isimleri ve font kararı: `cerez-politikasi.html:88-94`
  - pen test: `guvenlik.html:133`
  - DPA precedence/certification/SCC doğrulaması: `dpa.html:139`, `dpa.html:174`, `dpa.html:205`
  - terms SLA/liability/forum doğrulaması: `kullanim-kosullari.html:123`, `kullanim-kosullari.html:131`, `kullanim-kosullari.html:152`
  - subprocessor sözleşme doğrulaması: `kvkk.html:129`
- KVKK veri sorumlusu “Neryth Yazılım A.Ş.” ve adresi “European side · Kadıköy hub” olarak yazılmış: `kvkk.html:68-76`. Kadıköy İstanbul'un Anadolu yakasındadır; ifade kendi içinde çelişiyor.
- Hetzner/AWS/Postmark/Sentry/WhatsApp, processing location ve SCC iddiaları: `kvkk.html:119-129`, `dpa.html:177-205`.
- TLS 1.3, AES-256/KMS rotation, private VPC, backup/PITR, on-call, background check ve patch cadence iddiaları: `guvenlik.html:64-138`, `dpa.html:142-174`.

**Etki**

- Tüzel kişilik/adres/subprocessor/transfer mekanizması yanlışsa KVKK/GDPR aydınlatma ve sözleşme riski.
- HTML yorumları iç hukuk ve güvenlik hazırlık durumunu dışarı sızdırıyor.
- Güvenlik sayfasındaki doğrulanmamış iddialar satış ve sözleşme taahhüdüne dönüşebilir.

**Öneri**

- Hukuk sayfalarını “content freeze” altına al; counsel + production owner iki imzalı checklist olmadan yayınlama.
- Tüzel kişi ünvanı, MERSİS/ticaret sicil bilgisi, açık tebligat adresi ve privacy contact'ı doğrula.
- Subprocessor listesini gerçek data-flow/env envanterinden üret; sözleşme ve transfer mekanizmasını belge ID'siyle doğrula.
- Güvenlik iddialarını otomatik/manuel kanıta bağla; kanıt yoksa daha dar ve dürüst metin kullan.
- Tüm TODO/editorial comment'leri build sırasında fail eden leak gate'e ekle.

### P1 — Yüksek öncelik

#### P1-01 — Contact, login ve ürün domainleri yanlış/placeholder

**Kanıt**

- WhatsApp linki placeholder `905555555555`: `iletisim.html:47-52`.
- “Giriş” linki login yerine iletişim sayfasına gider: `assets/js/chrome.js:47-53`, `assets/js/chrome.js:72-78`; index statik kopyası `index.html:54-60`, `index.html:80-86`.
- Mocklarda `neryth.app/...`: `assets/js/widgets.js:19-49`, `assets/js/tour.js:32-103`, `urun.html:169-173`.
- Çözüm mini-panellerinde `app.neryth.io / ...`: örnek `cozumler.html:152-165`, aynı desen 11 sektörde tekrarlanıyor.
- Canlı doğrulama: `neryth.app` ve `app.neryth.io` DNS çözmüyor; çalışan ürün hostu `app.neryth.com`.

**Etki**

- Contact dönüşümü kırılır; kullanıcı yanlış/boş numaraya yönlenir.
- “Giriş” link purpose ile hedef uyuşmaz.
- Mock ekran “LIVE” derken var olmayan domain gösterir; güven ve marka bütünlüğü zedelenir.

**Öneri**

- Contact ve login hedeflerini tek config/manifestten üret.
- Placeholder telefon numarası için production build fail et.
- Mock URL metnini gerçek public host ile eşleştir veya `demo.neryth.com` gibi kontrollü, çözümleyen bir örnek host kullan.

#### P1-02 — Production bundle içinde origin kontrolsüz edit protokolü var

**Kanıt**

- Her sayfada `#twk` paneli runtime'da oluşturuluyor ve localStorage üzerinden tema/font/motion seçenekleri saklanıyor: `assets/js/v6.js:175-224`.
- Parent'a wildcard origin ile mesaj gönderiliyor: `assets/js/v6.js:224-233`.
- Incoming `message` handler `event.origin` ve `event.source` doğrulamadan `__activate_edit_mode` kabul ediyor: `assets/js/v6.js:228-232`.
- Panel production CSS içinde maksimum z-index ile taşınıyor: `assets/css/v6.css:539-560`.

**Etki**

- İç edit protokolü ve tasarım varyantları public source'a sızıyor.
- Canlıdaki `X-Frame-Options: DENY` framing saldırısını azaltıyor; fakat kod farklı host/preview'da frame edilirse herhangi bir parent paneli açabilir.
- Space Grotesk/Archivo gibi yalnız tweak paneli için tutulan fontlar ve ek CSS/JS payload'ı production'a taşınıyor.

**Öneri**

- Production build'den edit protokolünü tree-shake et; ayrı `preview` entrypoint kullan.
- Preview gerekiyorsa exact origin allowlist + `event.source === window.parent` + typed message schema kullan.
- `postMessage` hedefinde `'*'` kullanma.

#### P1-03 — Cookie/KVKK metni gerçek runtime ile uyuşmuyor

**Kanıt**

- Runtime `localStorage` anahtarları: `neryth-lang`, `neryth6-accent`, `neryth6-headfont`, `neryth6-anim`, `neryth6-bg`: tüm HTML head bootstrap'ları ve `assets/js/v6.js:10-29`, `assets/js/v6.js:178-184`, `assets/js/v6.js:215-222`.
- Cookie policy `nery_lang`, `nery_consent`, `nery_analytics`, session ve CSRF cookie'leri listeliyor: `cerez-politikasi.html:61-88`.
- Policy bir cookie bannerından preference değiştirilebileceğini söylüyor; bu pakette banner veya consent manager yok: `cerez-politikasi.html:97-105`.
- Google Fonts her sayfada consent öncesi dış network isteği olarak tanımlanmış: örnek `index.html:9-11`; policy de bunu kabul ediyor: `cerez-politikasi.html:91-94`.
- Demo/newsletter collection point'lerinde privacy notice linki yok: `iletisim.html:78-125`, `assets/js/chrome.js:92-99`.

**Etki**

- Aydınlatma metni gerçek depolama teknolojisi/anahtarlarıyla birebir değil.
- Form gerçek endpoint'e bağlandığında collection-time notice eksik kalır.
- Google Fonts IP/referrer aktarımı oluşturur; mevcut CSP'de zaten bloklu olduğu için self-host teknik ve privacy açısından ortak doğru çözümdür.

**Öneri**

- Runtime storage envanteriyle policy tablosunu otomatik karşılaştır.
- Tasarım tweak localStorage'ını production'dan kaldır.
- Demo/newsletter yanında kısa aydınlatma + KVKK/Gizlilik linki göster; marketing consent gerekiyorsa ayrı, unchecked opt-in kullan.
- Fontları self-host et ve dış font isteğini kaldır.

#### P1-04 — Legal sayfaların dili/HTML dili yanlış

**Kanıt**

- `kvkk.html`, `kullanim-kosullari.html`, `cerez-politikasi.html`, `guvenlik.html`, `dpa.html` `lang="tr"` ile açılıyor; gövde metinleri İngilizce ve `.L-tr/.L-en` eşleri yok. Örnek `kvkk.html:1-13`, `kvkk.html:55-77`; `dpa.html:1-13`.
- Ticari sayfalardaki title JS ile dil değiştiriyor; meta description yalnız Türkçe kalıyor: örnek `index.html:7-14`, `assets/js/v6.js:10-29`.

**Etki**

- Screen reader yanlış telaffuz dili kullanır.
- Turkish CTA'dan giren kullanıcı yasal metni Türkçe okuyamaz.
- İngilizce toggle sonrası title değişse bile description/canonical/hreflang değişmez.

**Öneri**

- Yasal metinleri gerçekten iki dilli üret veya ayrı `/tr/` ve `/en/` URL'lerine ayır.
- Her dil URL'sinde doğru `lang`, canonical ve karşılıklı `hreflang` kullan.
- Tek URL client toggle yaklaşımı kullanılacaksa en azından English blocklara `lang="en"` ekle; fakat SEO için ayrı URL daha sağlamdır.

#### P1-05 — Renk kontrastı WCAG AA altında

Tokenlardan hesaplanan kontrastlar:

| Kombinasyon | Oran | Durum |
|---|---:|---|
| `--ink-45` / `--bg` | 2.86:1 | Küçük normal metinde fail |
| `--accent` / `--bg` | 3.96:1 | Küçük normal metinde fail |
| `#FDF9F0` / `--accent` | 3.99:1 | 14.5 px CTA metninde fail |
| `--paper-on-dark-45` / `--ink` | 4.29:1 | Küçük normal metinde fail |
| `--crit` / `--bg` | 4.43:1 | Küçük normal metinde sınır altı |
| `--ink-25` / `--bg` | 1.71:1 | UI boundary/non-text contrast için zayıf |

**Kanıt:** tokenlar `assets/css/v6.css:7-36`; küçük `ink-45` metin kullanımı `assets/css/v6.css:104-110`, `assets/css/v6.css:240-273`, `assets/css/v6.css:416-429`; accent CTA `assets/css/v6.css:175-190`.

**Etki**

- Özellikle 9–11 px mono label/meta metinler zor okunur.
- CTA beyazı amber zeminde yeterli kontrast vermez.
- İnce input/control boundary'leri düşük görüş kullanıcılarında kaybolur.

**Öneri**

- Küçük metin için minimum 4.5:1; UI boundary/focus indicator için minimum 3:1 token seti üret.
- Amber CTA'da daha koyu amber veya koyu metin kullan.
- `ink-45` yalnız dekoratif/nonessential içerikte kalsın; gerçek label/meta için yeni `ink-60` benzeri token kullan.

W3C referansı: [WCAG 2.2 Understanding](https://www.w3.org/WAI/WCAG22/Understanding/).

#### P1-06 — Mobil drawer ve tab sistemi keyboard erişilebilir değil

**Kanıt**

- Drawer yalnız click ile açılıp kapanıyor; `Escape`, focus trap, focus return ve background `inert` yok: `assets/js/v6.js:47-71`.
- Browser testi: drawer açıldıktan sonra `Escape` gönderildi; `open=true`, `aria-hidden=false`, burger `aria-expanded=true` kaldı.
- Drawer açıkken body `overflow-y:auto`; arka sayfa scroll lock yok.
- Accordion çözüm button'ında `aria-expanded`/`aria-controls` güncellenmiyor: `assets/js/v6.js:64-69`, markup `assets/js/chrome.js:60-68`.
- Showcase tabları `role="tab"` ve `aria-selected` alıyor; fakat `id`, `aria-controls`, tabpanel ilişkisi, roving `tabindex` ve ArrowLeft/ArrowRight/Home/End keyboard davranışı yok: `assets/js/widgets.js:242-266`.
- Skip link yok; fixed nav öncesi doğrudan `main` atlama mekanizması bulunmuyor.
- Form inputlarında `outline:none`, focus farkı yalnız 1 px underline rengi: `assets/css/pages.css:79-86`.

**Etki**

- Keyboard/screen-reader kullanıcıları modal benzeri drawer'dan güvenli şekilde çıkamıyor.
- Tab semantiği ARIA Authoring Practices davranışını karşılamıyor.
- Focus görünürlüğü ve bypass blocks zayıf.

**Öneri**

- Drawer'ı erişilebilir dialog/navigation pattern olarak ele al; Escape, focus trap, focus return, background inert ve scroll lock ekle.
- Tabs için gerçek tablist-tab-tabpanel ilişkisi ve roving tabindex uygula; ya da semantik basit button grubu kullan.
- İlk focusable öğe olarak “İçeriğe geç” skip link ekle.
- Global `:focus-visible` tokenı: en az 2–3 px, en az 3:1 kontrast, offset ile.

W3C: [Target Size Minimum](https://www.w3.org/WAI/WCAG22/Understanding/target-size-minimum), [Focus Visible](https://www.w3.org/WAI/WCAG22/Understanding/focus-visible).

#### P1-07 — Auto-advance içerik için kalıcı pause/stop kontrolü yok

**Kanıt**

- Showcase 7.8 saniyede sürekli morph ediyor; pause yalnız mouse hover süresince: `assets/js/widgets.js:269-291`.
- Dashboard 3.6 saniyelik `setInterval` ile sürekli sahne değiştiriyor: `assets/js/tour.js:257-274`.
- Dashboard viewport'tan çıktıktan sonra interval durmuyor.
- OS reduced-motion ilk load'da yakalanıyor; preference runtime'da değişirse listener yok: `assets/js/widgets.js:13-14`, `assets/js/tour.js:8-12`.
- Tweak panelinden `data-anim="off"` sonradan seçilirse daha önce başlamış dashboard interval'ı temizlenmiyor.

**Etki**

- Otomatik güncellenen içerik odak/okuma sırasında değişebilir.
- Klavye kullanıcısının pause mekanizması yok.
- Offscreen interval gereksiz CPU/batarya tüketir.

**Öneri**

- Görünür, keyboard-accessible Play/Pause kontrolü; tercih local değil kullanıcı ayarı olarak saklanacaksa policy ile uyumlu olsun.
- `visibilitychange` ve IntersectionObserver ile offscreen/background timer'larını durdur.
- `matchMedia('(prefers-reduced-motion: reduce)')` change listener ekle.
- Kullanıcı tab/CTA ile etkileşince auto-advance'i o session için kapat.

W3C: [Pause, Stop, Hide](https://www.w3.org/WAI/WCAG22/Understanding/pause-stop-hide.html).

#### P1-08 — Deep-link başlığı sabit katmanların altında kalıyor

**Kanıt**

- `scroll-margin-top` tanımı yok.
- Nav fixed 64 px; sector nav sticky ve yaklaşık 47 px: `assets/css/v6.css:227-238`, `assets/css/v6.css:436-452`.
- 390 px browser testinde `cozumler.html#uretim` hedefi smooth scroll tamamlandıktan sonra `targetTop=0`, nav altı `65`, sector nav altı `111` ölçüldü.

**Etki**

- Sektör H2 ve ilk içerik yaklaşık 111 px kaplanıyor.
- Keyboard focus/deep-link hedefi görünür değil; WCAG 2.4.11 riski.

**Öneri**

- `.sector, [id] { scroll-margin-top: calc(var(--nav-h) + var(--secnav-h) + 16px); }` benzeri tokenlı çözüm.
- Focus alan öğeyi de görünür tutacak test ekle.

W3C: [Focus Not Obscured Minimum](https://www.w3.org/WAI/WCAG22/Understanding/focus-not-obscured-minimum).

### P2 — Orta öncelik

#### P2-01 — SEO temeli eksik

**Kanıt**

- 12/12 sayfada canonical yok.
- 12/12 sayfada Open Graph/Twitter Card yok.
- 12/12 sayfada JSON-LD yok.
- 12/12 sayfada hreflang yok.
- Yalnız 7 ticari sayfada meta description var; 5 legal/security sayfada yok.
- Zip içinde `robots.txt`, `sitemap.xml`, favicon/site icon ve web manifest yok.
- Footer kolon başlıkları `h5`; sayfa heading hiyerarşisini atlıyor: `assets/js/chrome.js:101-134`, index statik kopyası `index.html:270-305`.

**Öneri**

- Her route için unique title + description + canonical + OG/Twitter.
- Organization, WebSite, SoftwareApplication/Product ve uygun FAQPage schema'larını gerçek içerik ve fiyat durumu ile ekle.
- Ayrı TR/EN URL ve karşılıklı hreflang.
- `sitemap.xml`, `robots.txt`, favicon seti, `site.webmanifest`.
- Footer label'larını heading yerine uygun semantik veya hiyerarşik heading yap.

#### P2-02 — Ana thread üzerinde gereksiz motion maliyeti

**Kanıt**

- Üç büyük fixed blurred aurora katmanı sürekli animate ve indefinite `will-change` kullanıyor: `assets/css/v6.css:139-166`.
- Hero iki blurred SVG blob + SMIL path morph çalıştırıyor: `index.html:93-97`, `assets/css/widgets.css:8-20`, `assets/js/widgets.js:309-324`.
- V6 üç ayrı scroll pipeline kuruyor: reveal, parallax, scrollspy; her biri rAF ve layout read kullanıyor: `assets/js/v6.js:73-159`.
- Product tour iki ek scroll/resize pipeline ve çok sayıda timer/rAF kullanıyor: `assets/js/tour.js:194-207`, `assets/js/tour.js:257-274`.
- Showcase `mousemove` olayını throttle etmeden her eventte CSS variable ve cursor konumu yazıyor: `assets/js/widgets.js:280-291`.
- Morph `filter:blur()` + scale + box-shadow kombinasyonu kullanıyor: `assets/css/widgets.css:43-77`.

**Risk**

- Düşük/orta seviye mobilde layer promotion, raster ve battery maliyeti.
- Scroll sırasında farklı listener'ların layout read yapması INP/jank riskini artırır.
- `will-change` sürekli açık bırakıldığı için memory/layer maliyeti kalıcı.

**Öneri**

- Reveal/parallax/scrollspy'ı IntersectionObserver + tek scheduler altında birleştir.
- Fixed blur aurora'yı mobilde static raster/gradient yap; `will-change` yalnız animasyon öncesi/sonrası yönetilsin.
- Mousemove'u rAF throttle et; coarse pointer'da tamamen kapat.
- Offscreen animasyon ve interval'ları durdur.
- Morph sırasında `filter:blur` yerine opacity + transform; box-shadow katmanlarını azalt.

#### P2-03 — `prefers-reduced-data` ve düşük donanım fallback'i yok

Reduced-motion temeli doğru yönde:

- global reduce rule: `assets/css/v6.css:81-88`
- reveal fallback: `assets/css/v6.css:127-137`
- morph fallback: `assets/css/widgets.css:68-77`
- tour fallback: `assets/css/tour.css:17-23`, `assets/css/tour.css:151-154`

Ancak `prefers-reduced-data`, `Save-Data`, low-memory/device fallback veya “static poster first” modu yok.

**Öneri**

- Reduced-data'da hero blobs, aurora, parallax, auto-tour ve alt-fold high-res görselleri kapat.
- Ürün demosu için erişilebilir static screenshot/poster + kullanıcı başlatmalı motion sun.
- `content-visibility:auto` ve `contain-intrinsic-size` ile çok uzun solution/product sayfalarını bölümlere ayırmayı test et.

#### P2-04 — Görsel pipeline modern format ve responsive source kullanmıyor

**Ölçüm**

- 14 JPEG toplamı: **1.025.093 byte**.
- Tamamı baseline JPEG; progressive değil.
- WebP Q80 in-memory karşılaştırması: **721.770 byte**, yaklaşık **%29,6 daha küçük**.
- `cozumler.html` tek başına 12 JPEG referansı taşır; tümü lazy olsa da sayfa sonuna kadar scroll edilirse yaklaşık 1 MB image payload oluşur.
- Dört sektör görseli portrait `800×1000` (`tesis`, `lojistik`, `tarim`, `genel`), 4:3 landscape frame içinde `object-fit:cover` ile önemli dikey crop alır.
- Hiçbir `<img>` üzerinde intrinsic `width`/`height` yok; `srcset`/`sizes`/`picture` yok.
- Hero eager fakat `fetchpriority="high"` ve preload yok: `index.html:125-137`.

**Dosya tablosu**

| Grup | Boyut / adet | Not |
|---|---:|---|
| `hero.jpg` | 109.699 B · 1500×837 | Muhtemel üst bölüm/LCP adayı |
| `end-frame.jpg` | 108.245 B · 1500×818 | Çoklu sayfada tekrar kullanılıyor |
| `manifesto.jpg` | 117.836 B · 1500×837 | Outro/background |
| 11 sektör görseli | 689.313 B | 4 portrait, 7 landscape |
| Founder SVG | 1.924 B | Placeholder; production asset değil |

**Öneri**

- AVIF + WebP + JPEG fallback; 480/768/1024/1500 width türevleri.
- Doğru `srcset`/`sizes`; mobile'a 1500 px görsel gönderme.
- Intrinsic width/height veya aspect-ratio contract'ı ekle.
- Hero gerçek LCP ise `fetchpriority=high` + yalnız gerekli preload; değilse eager kararını ölçümle doğrula.
- Portrait sektör görselleri için mobile/desktop art-direction crop üret.
- Founder placeholder'larını yayın öncesi gerçek, optimize, izinli portrelerle değiştir veya fotoğraf bölümünü kaldır.

#### P2-05 — Font yükü ve privacy maliyeti gereksiz yüksek

**Kanıt**

- Tek Google Fonts isteği 5 aile ve 14 weight/style kombinasyonu talep ediyor: tüm HTML head'leri, örnek `index.html:9-11`.
- Chrome UA CSS'i 51 `@font-face`, 19 unique WOFF2 URL tanımlıyor.
- Generic UA TTF karşılığı 14 dosyada toplam yaklaşık 1.186 MB.
- Default görünüm fiilen Bricolage/Hanken/JetBrains kullanıyor; Space/Archivo production tweak paneline hizmet ediyor: `assets/css/v6.css:33-55`, `assets/js/v6.js:187-203`.

**Öneri**

- Production'da en fazla 2 aile + bir sistem monospace veya tek variable family.
- Turkish/Latin-ext subset'i self-host WOFF2; kritik weight'i preload, kalanını lazy.
- Tweak-only Space/Archivo'yu production bundle'dan çıkar.
- Font metric override (`size-adjust`, `ascent-override`) ile fallback shift'ini azalt.

#### P2-06 — JS kapalı/hata durumunda ortak chrome kayboluyor

Subpage'ler nav/footer'ı boş placeholder olarak taşır ve `chrome.js` ile `outerHTML` inject eder: örnek `urun.html:20-23`, `urun.html:232-237`; injector `assets/js/chrome.js:147-150`.

JS/CSP/load hatasında:

- navigation yok,
- footer/legal linkler yok,
- newsletter label/form yok.

**Öneri:** static include/build-time partial kullan; nav/footer HTML çıktının içinde olsun. JS yalnız etkileşim eklesin.

#### P2-07 — Asset cache busting yok

Dosyalar `v6.css`, `pages.css`, `v6.js`, `chrome.js` gibi sabit isimlerle referanslanıyor. Uzun cache verilirse eski HTML/yeni asset veya tersi yaşanabilir; kısa cache verilirse repeat visit avantajı kaybolur.

**Öneri:** content hash'li filename + immutable cache; HTML kısa/no-cache ve ETag. Release manifest yalnız allowlist assetleri yayınlasın.

### P3 — İyileştirme / polish

#### P3-01 — Küçük interaktif hedefler ve touch yoğunluğu

Tarama, çok sayıda footer/inline linki 24 px yükseklik altında buldu. WCAG 2.5.8 inline text link istisnaları nedeniyle hepsi otomatik fail değildir; ancak dil switch 32 px, bazı mono linkler ve nav altı kontroller 44 px best-practice altında: `assets/css/v6.css:218-220`, `assets/css/v6.css:447-452`.

Önemli kontrol ve switchlerde 44×44 px hedefle; inline prose linklerinde yeterli satır yüksekliği ve spacing koru.

#### P3-02 — Mock içindeki sahte link semantiği

Rapor mock'unda `CSV`/`PDF` için `href` olmayan `<a>` üretiliyor: `assets/js/widgets.js:128-132`, `assets/js/tour.js:94-103`. Bunlar dekoratif demo ise `<span>`; interaktif ise gerçek button/link olmalı.

#### P3-03 — Favicon 404 ve eksik browser identity

Local browser `favicon.ico` istedi; zipte dosya yok. Konsolda JS error yok fakat asset inventory favicon isteğini gösterdi. Favicon seti ve manifest eklenmeli.

#### P3-04 — ARIA/i18n label tutarsızlığı

`aria-label="Primary"`, `aria-label="Language"`, burger `aria-label="Menü"`, tweak “Close/Tweaks” sabit dilde: `assets/js/chrome.js:13-14`, `assets/js/chrome.js:47-55`, `assets/js/v6.js:187-197`. Dil değişince accessible name'ler de çevrilmeli.

## 5. Link ve asset bütünlüğü

### Geçen kontroller

- 12/12 HTML rota dosyası mevcut.
- Tüm local stylesheet/script/image targetları mevcut.
- Tüm cross-page sektör/modül fragment hedefleri mevcut.
- Duplicate HTML ID bulunmadı.
- Statik form control label ilişkileri mevcut.
- 4 JS dosyası syntax check geçti.
- Browser konsolunda taranan rotalarda JS warning/error gözlenmedi.

### Dikkat

- `kaynaklar.html:150` üzerindeki `#footEmail` hedefi source HTML'de yok, `chrome.js` footer injection'ı sonrası oluşuyor. Runtime'da çalışır; JS kapalıysa broken fragment olur.
- `cozumler` sektör nav overflow'u kontrollü yatay scroll; body leak değil.
- `overflow-x:hidden` potansiyel taşmayı maskeleyebilir; release testinde element-level leak assertion kalmalı.

## 6. Secret / debug / internal leak sonucu

### Bulunmadı

- API key, bearer token, password, DSN, private key veya high-confidence secret.
- `.map`/`sourceMappingURL`.
- `debugger`, `console.log` veya stack dump.
- Gerçek müşteri e-posta/telefon/veri kaydı.
- XHR/fetch/analytics SDK.

### Bulundu

- Internal edit-mode protocol ve tweak paneli: `assets/js/v6.js:175-233`.
- Wildcard `postMessage`: `assets/js/v6.js:224-233`.
- Yanlış/çözülmeyen internal-looking hostlar: `neryth.app`, `app.neryth.io`.
- 10 public TODO comment; hukuk/güvenlik hazırlık durumunu sızdırıyor.
- Synthetic mock isimler/ID'ler (`Mert Yılmaz`, `Morgan Reyes`, `WO-2041`, `MAN-FP-001`). Bunlar gerçek PII görünmüyor; yine de demo-data manifestinde “synthetic” olarak kayıt altına alınmalı.

## 7. Performance risk değerlendirmesi

### Network

| Route/bundle | Raw | gzip -9 |
|---|---:|---:|
| `index.html` | 25.131 B | 6.135 B |
| `cozumler.html` | 44.716 B | 8.353 B |
| `urun.html` | 16.427 B | 4.927 B |
| `v6.css` | 29.506 B | 6.844 B |
| `widgets.css` | 18.210 B | 4.229 B |
| `tour.css` | 15.892 B | 3.570 B |
| `v6.js` | 9.323 B | 2.924 B |
| `widgets.js` | 21.364 B | 7.032 B |
| `tour.js` | 32.482 B | 10.280 B |

HTML/CSS/JS transfer boyutları gzip altında makul. Asıl risk font israfı, tüm route'larda ortak external font bağımlılığı ve motion CPU maliyeti.

### LCP riski

- Hero foto `loading="eager"` ama `fetchpriority`/preload yok: `index.html:125-127`.
- External font CSS render path'e ek host/TLS bağımlılığı getiriyor.
- Font fallback sonrası satır kırımı değişebilir.
- Büyük blurred fixed layerlar ilk render compositing maliyetini artırabilir.

### CLS riski

- Hiçbir img intrinsic `width`/`height` taşımıyor.
- Mevcut CSS çoğu image container'ına height/aspect-ratio verdiği için testte görünür root layout leak olmadı; yine de font swap ve CSS gecikmesiyle shift riski var.
- Build-time intrinsic dimension yazmak daha güvenli.

### INP riski

- 5 ayrı scroll/resize pipeline, mousemove write, sürekli interval/morph.
- Uzun `urun` ve `cozumler` sayfalarında çok DOM + offscreen timer.
- Eventlerin çoğu passive/rAF, bu olumlu; fakat scheduler'lar birleşik değil.

Google'ın güncel “good” eşikleri: p75'te LCP ≤2,5 s, INP ≤200 ms, CLS ≤0,1. Kaynak: [web.dev Web Vitals](https://web.dev/articles/vitals?hl=en).

## 8. Önerilen performance bütçesi

Bu bütçe mobile p75 hedefidir; CI budget + production RUM birlikte uygulanmalı.

| Kalem | Hard budget | Hedef |
|---|---:|---:|
| LCP | ≤2,5 s | ≤2,0 s |
| INP | ≤200 ms | ≤150 ms |
| CLS | ≤0,10 | ≤0,05 |
| TTFB | ≤800 ms | ≤500 ms |
| Initial HTML (compressed) | ≤30 KB | ≤15 KB |
| Initial CSS (compressed) | ≤35 KB | ≤25 KB |
| Initial JS (compressed) | ≤50 KB | ≤35 KB |
| Initial total transfer, font dahil, hero hariç | ≤250 KB | ≤180 KB |
| LCP image | ≤120 KB | ≤90 KB |
| Toplam first viewport image | ≤180 KB | ≤130 KB |
| Tek lazy image | ≤90 KB | ≤70 KB |
| Toplam route image payload | ≤800 KB | ≤600 KB |
| Font | ≤150 KB | ≤100 KB; en fazla 2 aile |
| Long task | Tek event ≤50 ms | p95 ≤30 ms |
| Third-party origin | ≤1 | 0 tercih edilir |

## 9. Sıfır leak checklist

### Build artifact

- [ ] Publish allowlist yalnız HTML, hash'li CSS/JS, optimize image/font, favicon/manifest/robots/sitemap içeriyor.
- [ ] `node_modules`, backup, `.env*`, source map, zip, design source, temp/report ve editor bundle yayınlanmıyor.
- [ ] `TODO|FIXME|localhost|127.0.0.1|neryth.app|app.neryth.io|__activate_edit_mode|postMessage(..., '*')` production gate'te fail.
- [ ] Secret scanner + high-entropy scanner çalışıyor.
- [ ] Synthetic demo data manifesti var; gerçek kullanıcı/müşteri ismi, e-posta, telefon, asset ID yok.
- [ ] Source map gerekiyorsa public değil, authenticated Sentry upload sonrası artifact'tan siliniyor.

### Network/CSP

- [ ] `default-src 'self'`; nonce/hash dışı inline script yok.
- [ ] `font-src 'self'`; fontlar self-host.
- [ ] `connect-src` explicit allowlist; beklenmeyen fetch/XHR/beacon sıfır.
- [ ] `form-action 'self'`; form endpoint exact same-origin.
- [ ] `frame-ancestors 'none'` CSP içinde de var; yalnız X-Frame-Options'a güvenilmiyor.
- [ ] `object-src 'none'`, `base-uri 'self'`, HSTS, nosniff, referrer-policy, permissions-policy korunuyor.
- [ ] Third-party script varsa SRI/nonce ve data-flow owner onayı var.

### Forms/PII

- [ ] Collection-time KVKK/Gizlilik linki görünür.
- [ ] Marketing consent ayrı, açık ve default unchecked.
- [ ] Client + server validation; max length, type, allowlist, normalization.
- [ ] Rate limit, abuse kontrolü, honeypot ve idempotency.
- [ ] Logs/body traces PII redaction.
- [ ] Retention ve deletion job policy metniyle aynı.
- [ ] Başarı yalnız server 2xx sonrası; error/offline/retry state erişilebilir.
- [ ] Form test payload'ı synthetic; production CRM/mailbox'a test PII gitmiyor.

### Hukuk/operasyon

- [ ] Tüzel ünvan, adres, privacy/security contact doğrulandı.
- [ ] Subprocessor ve data-location listesi canlı mimariyle eşleşiyor.
- [ ] SCC/DPA/link ve sözleşme statüsü counsel tarafından onaylandı.
- [ ] Encryption, backup, RPO/RTO, patch, on-call, Sentry ve retention iddialarının güncel kanıtı var.
- [ ] Cookie/storage envanteri runtime ile otomatik karşılaştırılıyor.
- [ ] Public source içinde hukuk/security TODO kalmadı.

### UI/a11y/performance

- [ ] 360/390/768/1440 × 12 route overflow ve screenshot diff gate.
- [ ] Keyboard: skip link, drawer, Escape, focus trap/return, tabs, forms.
- [ ] axe/WCAG AA; kontrast token testleri.
- [ ] Reduced-motion ve reduced-data screenshot/behavior testleri.
- [ ] LCP/CLS lab gate; INP için production RUM p75.
- [ ] Offscreen timer/animation sıfır; background tabda interval duruyor.

## 10. Önerilen düzeltme sırası

### Gate A — Production güvenliği ve doğruluk

1. CSP uyumlu external bootstrap/form JS.
2. Edit/tweak protokolünü production'dan çıkar.
3. Gerçek form endpoint/state/validation/spam/privacy.
4. Placeholder WhatsApp, login ve üç domain tutarsızlığını düzelt.
5. Legal counsel + infra truth review; 10 TODO'yu temizle.

### Gate B — Erişilebilirlik ve dil

1. Kontrast tokenları.
2. Drawer/tabs/skip link/focus-visible.
3. Deep-link `scroll-margin`.
4. Legal TR/EN ayrımı ve doğru `lang`/hreflang.
5. Auto-advance pause/stop.

### Gate C — Performance ve media

1. Self-host, subset font; tweak fontlarını çıkar.
2. AVIF/WebP/srcset/sizes/dimensions/art direction.
3. Motion scheduler/offscreen pause/mousemove throttle.
4. Hash'li asset ve cache policy.
5. Lighthouse + throttled trace + RUM.

### Gate D — SEO ve release automation

1. Canonical/OG/Twitter/schema/hreflang.
2. sitemap/robots/favicon/manifest.
3. Link checker, CSP smoke, secret/TODO/internal-host scanner.
4. 48-view matrixi CI smoke testine çevir.

## 11. Son karar

**Mevcut V6 paketi tasarım keşfi ve yeniden tasarım için iyi bir kaynak, fakat production artifact olarak hazır değil.** Görsel layout 48 viewport/route kombinasyonunda şaşırtıcı derecede stabil; buna rağmen CSP, sahte form başarısı ve doğrulanmamış hukuk/güvenlik metinleri doğrudan ship-blocker. İlk uygulama sprinti “WOW animasyonu eklemek” değil, önce **doğru veri akışı + sıfır leak + CSP + legal truth** olmalı. Aksi hâlde pırıl pırıl vitrinin arkasında lead'leri yiyen küçük bir kara delik bırakmış oluruz.
