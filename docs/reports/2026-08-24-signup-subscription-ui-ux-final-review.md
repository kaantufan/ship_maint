# Neryth — Self-Service Kayıt, Abonelik ve Yasal Sayfalar UI/UX Final Denetimi

**Tarih:** 2026-08-24
**Worktree:** `/Users/kaantufan/Desktop/neryth-pricing-signup-20260823` (branch `codex/pricing-signup-paddle-20260823`)
**Uygulama:** `http://127.0.0.1:4175` · **Landing:** `http://127.0.0.1:8422`
**Kapsam:** Kayıt → e-posta doğrulama → giriş → erişim/personel yönetimi → abonelik → fiyatlandırma → yasal sayfalar

---

## 1. Verdict

### `APPROVE_WITH_CHANGES`

Bu denetimde **1 adet P0 huni kırılması** bulundu ve düzeltildi: doğrulama bağlantısının süresi dolduğunda kullanıcıya ekranda *"yeni bağlantı isteyin"* deniyordu, fakat frontend'de yeniden gönderme işlevi **hiç yoktu** (backend'de `POST /register/resend-verification` hazır ve çalışır durumda, frontend'de 0 çağrı). Bu, self-service kayıt hunisini süresi dolan her kullanıcı için kalıcı çıkmaza sokuyordu.

Bunun dışında ürün genel olarak iyi durumda. Özellikle şunlar doğru kurgulanmış ve doğrulandı:

- Fiyat/limitler kanonik kaynaktan geliyor ve backend zorlamasıyla birebir tutuyor (2/10/30 kullanıcı).
- Ücretli checkout kapalı, yükseltme/iptal "talep" olarak dürüstçe sunuluyor, anında gerçekleşme iddiası yok.
- Referans ekran görüntüsündeki 4 sorunun **tamamı** kaynakta zaten düzeltilmiş durumda (§4).
- 11 locale tam parity'de, i18n leak yok.

**Canlıya çıkış için 2 blokan iş kaldı** (kodlanmadı, §7): korumalı sayfaların gerçek tarayıcı doğrulaması ve yasal metinlerin hukukçu incelemesi.

---

## 2. İncelenen Rota / State / Viewport Matrisi

**Doğrulama yöntemi:** `BROWSER` = gerçek tarayıcıda DOM + accessibility tree + hesaplanmış stil ölçümü. `SOURCE` = kaynak kodu + birim testleri.

### 2.1 Public uygulama rotaları — tam tarayıcı doğrulaması

| Rota | 375 | 768 | 1440 | 320 | TR | EN | Durumlar | Yöntem |
|---|:--:|:--:|:--:|:--:|:--:|:--:|---|---|
| `/login` | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | idle, validation, loading | BROWSER |
| `/register` | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | idle, error, submitted(pending) | BROWSER + SOURCE |
| `/verify-email` | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | verifying, success, expired, already-used, unavailable, setup, saving | BROWSER + SOURCE |

Ek kontroller: yatay kaydırma yok (320/375/768/1440), `prefers-reduced-motion` global reset mevcut (`index.css:1053`), koyu tema **bilinçli olarak** devre dışı (`.auth-light` — "always Light Nordic (v7.5)", tutarlı uygulanmış, kusur değil).

### 2.2 Landing ve yasal sayfalar — tam tarayıcı doğrulaması

| Rota | 375 | 1440 | Notlar | Yöntem |
|---|:--:|:--:|---|---|
| `/tr/fiyatlandirma/`, `/en/pricing/` | ✅ | ✅ | Karşılaştırma tablosu `role=region` + `tabindex=0` + `aria-label` + `<caption>` + görünür kaydırma ipucu ile doğru kurgulanmış; sayfa gövdesi yatay kaymıyor | BROWSER |
| `/tr/gizlilik/`, `/en/privacy/` | ✅ | ✅ | h1 + 12×h2, kırık iç bağlantı yok, skip-link var, sticky TOC | BROWSER |
| `/tr/`, `/en/`, `/tr/urun/`, `/tr/cozumler/`, `/tr/hakkimizda/`, `/tr/iletisim/` ve 6 yasal rota | ✅ | ✅ | 26 sayfa SEO PASS; 138 Playwright testi PASS (14 kanonik rota × overflow/CSP/H1/motion/no-JS) | BROWSER + suite |

### 2.3 Korumalı rotalar — ⚠️ tarayıcıda DOĞRULANMADI

| Rota | Yöntem | Neden |
|---|---|---|
| `/access-management` | **SOURCE** | Oturum yok |
| `/personnel` | **SOURCE** | Oturum yok |
| `/settings/subscription` | **SOURCE** | Oturum yok |
| `/settings/subscription/manage` | **SOURCE** | Oturum yok |
| `/admin/registrations` | **SOURCE** | Oturum yok |

Tarayıcıdaki refresh token'ın süresi dolmuştu (`POST /api/auth/refresh` → **401**). Talimat gereği giriş bilgisi tahmin edilmedi ve veritabanı değiştirilmedi. Bu 5 rota **"incelendi" olarak işaretlenmemiştir** — kaynak kodu ve birim testleriyle denetlendiler, gerçek tarayıcı doğrulaması bekliyor (§7.1).

---

## 3. Bulunan Problemler

### P0 — Kullanıcı akışını tamamen bozan

#### P0-1 · Süresi dolan doğrulama bağlantısı kalıcı çıkmaz — hesap asla aktive edilemiyor · **DÜZELTİLDİ**

- **Rota:** `/verify-email` · **Viewport:** tümü · **Diller:** 11'i de
- **Kullanıcı etkisi:** Kayıt olan bir müşterinin doğrulama bağlantısının süresi dolduğunda (veya bağlantı geçersizse) ekranda *"Bu doğrulama bağlantısının süresi doldu. Giriş sayfasına dönün **veya yeni bağlantı isteyin**."* yazıyordu. Ancak sayfadaki tek eylem "Girişe Git" idi; giriş de doğrulanmamış hesapta başarısız oluyor. Kullanıcı **hiçbir şekilde** çalışma alanını aktive edemiyordu. Metin, var olmayan bir eylemi tarif ediyordu.
- **Kanıt (öncesi):** accessibility tree `/verify-email` → sadece `heading` + `generic` + `link "Girişe Git" href="/login"`. Frontend genelinde `resend-verification` araması: **0 sonuç**. Backend'de uç nokta hazır: `backend/src/routes/registration.ts:237` (`router.post('/resend-verification', ...)`), rate-limitli ve hedef-bağımsız.
- **Dosya:** `frontend/src/pages/VerifyEmailResult.tsx:210-226` (öncesi), i18n `verifyEmailResult.expiredBody` (11 locale)

---

### P1 — Ciddi anlaşılabilirlik / yanlış yönlendirme / erişilebilirlik

#### P1-1 · Giriş sayfasından kayıt sayfasına hiçbir yol yok · **DÜZELTİLDİ**

- **Rota:** `/login` · **Viewport:** tümü
- **Kullanıcı etkisi:** Self-service kayıt canlıya alınmış olmasına rağmen giriş kartının tek alt metni *"Erişim için yöneticinizle iletişime geçin"* idi ve `/register`'a bağlantı yoktu. `/register` → `/login` bağlantısı vardı, tersi yoktu (asimetrik huni). Landing'den gelmeyen veya doğrudan `/login` açan her ziyaretçi için kayıt hunisi görünmezdi; üstelik metin "kayıt olamazsın, yöneticine sor" mesajı vererek aktif ürün sözleşmesiyle çelişiyordu.
- **Kanıt:** `Login.tsx:328-330` — yalnızca `t('auth.contactAdmin')`; dosyada `/register` string'i yok.
- **Not:** `auth.noAccount` ve `auth.signUp` anahtarları 11 locale'de **zaten mevcut ve kullanılmıyordu** — yeni anahtar gerekmedi.

#### P1-2 · Oturum süresi dolunca korumalı rotalar sonsuz yükleme ekranında kilitleniyor · **DÜZELTİLDİ**

- **Rota:** tüm korumalı rotalar · **Viewport:** tümü
- **Kullanıcı etkisi:** Denetim sırasında **canlı olarak yaşandı**: `/access-management` açıldı, `POST /api/auth/refresh` → 401 döndü, sayfa `/login`'e yönlendirmek yerine "Yükleniyor..." spinner'ında **süresiz** takılı kaldı. Kullanıcı için ürün donmuş görünür; kurtulmanın tek yolu storage'ı elle temizlemek.
- **Kök neden:** `ProtectedRoute` içinde bootstrap denemesini bir kez çalıştıran koruma `useRef` ömürlü (`anonymousBootstrapStarted`), fakat hata yakalayıcı effect-çalıştırması ömürlü `active` bayrağına bağlıydı. StrictMode'un çift çalıştırması (ve genel olarak herhangi bir dependency değişimi) `active`'i `false` yaptığı için **tek bootstrap denemesinin reddi hiçbir zaman kaydedilmiyordu** → `anonymousBootstrapFailed` sonsuza kadar `false` → `PageLoader` kalıcı.
- **Kanıt:** `auth-storage` state = `{isAuthenticated:false, hasUser:false, hasToken:false}` iken DOM `h1 = "Yükleniyor..."`, `location.pathname = "/access-management"`.
- **Dosya:** `frontend/src/App.tsx` — `ProtectedRoute` anonim bootstrap effect'i

#### P1-3 · Yasal onay kutusu hangi belgeleri kabul ettiğini ekran okuyucuya söylemiyordu · **DÜZELTİLDİ**

- **Rota:** `/register` · **Viewport:** tümü
- **Kullanıcı etkisi:** Onay kutusunun `aria-label`'ı yalnızca `register.acceptLegal` = *"Zorunlu belgeleri kabul ediyorum:"* idi. `aria-label`, sarmalayan `<label>` içeriğini **ezdiği** için görünür metindeki "Koşullar" ve "Gizlilik Bildirimi" bağlantıları erişilebilir adın dışında kalıyordu. Ekran okuyucu kullanıcısı **neyi kabul ettiğini bilmeden** hukuki rıza veriyordu. WCAG 2.1 AA **2.5.3 Label in Name** ihlali.
- **Kanıt (öncesi):** accessibility tree → `checkbox "Zorunlu belgeleri kabul ediyorum:"`, görünür metin ise "Zorunlu belgeleri kabul ediyorum: Koşullar ve Gizlilik Bildirimi".
- **Dosya:** `frontend/src/pages/Register.tsx:205-213`

#### P1-4 · Yasal bağlantılar aynı sekmede açılıp doldurulmuş kayıt formunu yok ediyordu · **DÜZELTİLDİ**

- **Rota:** `/register` · **Viewport:** özellikle mobil
- **Kullanıcı etkisi:** "Koşullar" / "Gizlilik Bildirimi" bağlantılarında `target` yoktu ve **harici bir alan adına** (`https://neryth.com/...`) gidiyorlardı. Kullanıcı 6 alanı doldurup rıza metnini okumak isterse formun tamamı kayboluyordu (form state `useState`'te, kalıcılık yok). Rıza metnini okumak, kaydı bırakmanın cezasıyla geliyordu.
- **Dosya:** `frontend/src/pages/Register.tsx:209-211`

#### P1-5 · Deneme banner'ı CTA'sı yaptığı şeyi söylemiyordu · **DÜZELTİLDİ**

- **Rota:** tüm oturum açık sayfalar (Layout banner'ı) · **Viewport:** tümü
- **Kullanıcı etkisi:** Buton metni `trial.contactSales` = *"Satışla İletişime Geçin"* idi, fakat bağlantı `/settings/subscription/manage` — uygulama içi bir sayfaya gidiyordu. Kullanıcı satış ekibine ulaşacağını sanıp abonelik ekranına düşüyordu. "CTA gerçekten yaptığı şeyi mi söylüyor?" kriteri başarısız.
- **Dosya:** `frontend/src/components/TrialBanner.tsx:58-71`
- **Not:** `subscription.manageAction` ("Aboneliği yönet") anahtarı 11 locale'de zaten vardı.

#### P1-6 · Deneme banner'ı, en kritik olduğu son gün tamamen kayboluyordu · **DÜZELTİLDİ**

- **Rota:** tüm oturum açık sayfalar · **Viewport:** tümü
- **Kullanıcı etkisi:** Erken çıkış koşulu `if (!daysLeft || ...) return null` idi. `daysLeft === 0` — yani değerlendirmenin **son günü** — JavaScript'te falsy olduğu için banner tamamen gizleniyordu. 30 günlük değerlendirmenin süresi dolmasına saatler kala kullanıcı hiçbir uyarı görmüyordu. `isExpired` dalı ise yalnızca negatif değerlerde çalışabildiği için pratikte büyük ölçüde erişilemezdi.
- **Dosya:** `frontend/src/components/TrialBanner.tsx:29`

#### P1-7 · Banner kapatma butonunun erişilebilir adı ve dokunma alanı yoktu · **DÜZELTİLDİ**

- **Rota:** tüm oturum açık sayfalar · **Viewport:** özellikle mobil
- **Kullanıcı etkisi:** `<button>` yalnızca 14px'lik bir `X` ikonu içeriyordu; `aria-label` yok → ekran okuyucu "buton" diye okuyor, ne yaptığı bilinmiyor (WCAG 4.1.2). Ayrıca padding sınıfı olmadığı için tıklama alanı ~14×14px → WCAG 2.5.5 (44px) çok altında, mobilde isabet ettirmek zor.
- **Dosya:** `frontend/src/components/TrialBanner.tsx:73-79`

#### P1-8 · Admin panelinde ham veritabanı plan kodu gösteriliyordu · **DÜZELTİLDİ**

- **Rota:** `/admin/registrations` · **Viewport:** masaüstü tablo
- **Kullanıcı etkisi:** Abonelik sütunu `registration.subscription.planCode` değerini **ham** basıyordu: `evaluation`, `basic`, `pro`, `enterprise`. Bunlar iç `internalPlanCode` değerleridir. Müşteri "Complete" görürken admin "pro" görüyordu — destek görüşmelerinde doğrudan hata kaynağı. Ürün sözleşmesi: *"Kullanıcıya Prisma enum, veritabanı alanı... gibi iç isimler gösterilmemeli."*
- **Kanıt:** `AdminRegistrations.tsx:221` (öncesi) vs `shared/commercial/catalog.mjs:32,49,67` (`internalPlanCode: 'basic' | 'pro' | 'enterprise'`)
- **Not:** Kanonik eşleyici `planNameKey()` zaten mevcuttu ve `Subscription.tsx` tarafından kullanılıyordu.

---

### P2 — Kalite ve tutarlılık

#### P2-1 · Türkçe fiyatlandırma metninde yarım çeviri · **DÜZELTİLDİ**

- **Rota:** `/tr/fiyatlandirma/` · **Viewport:** tümü
- **Kullanıcı etkisi:** Türkçe ticari metnin ortasında çevrilmemiş İngilizce ürün isimleri vardı — Türk alıcı için ürün yarım yerelleştirilmiş görünüyordu:
  - *"...varlık kayıtları ve **export**"* → aynı tabloda başka bir satır "dışa aktarma" diyordu (**sayfa kendi içinde tutarsızdı**)
  - *"Core kapsamı + **inventory**, **purchasing**, **advanced reports** ve API"*
  - *"**Fair use**; sınır siparişte yazılır"*
  - *"...doğrulama tamamlanmadan **login session** veya aktif **workspace** verilmez"* — üstelik uygulama aynı kavrama "çalışma alanı" diyor (`register.evaluationSummary`)
- **Not:** Paket adları (Evaluation/Core/Complete/Enterprise) plan gereği **bilinçli olarak** İngilizce bırakıldı ve dokunulmadı.
- **Dosya:** `scripts/landing/v61-source/pages/pricing.html:103,104,110,111,133`

#### P2-2 · Yasal sayfa başlıklarında dekoratif numara ekran okuyucuya iki kez okunuyordu · **DÜZELTİLDİ**

- **Rota:** 12 yasal sayfanın tamamı (TR + EN) · **Viewport:** tümü
- **Kullanıcı etkisi:** Markup `<h2><span class="n">01</span>1. Kapsam ve sorumlu taraf</h2>` şeklindeydi; `aria-hidden` yoktu. Ekran okuyucu her başlıkta **"sıfır bir bir nokta Kapsam..."** diye numarayı iki kez okuyordu. Aynı sorun içindekiler (TOC) bağlantılarında da vardı — 12 sayfa × 12 başlık × 2 dil.
- **Dosya:** `scripts/landing/templates/legal.mjs:10,17`

#### P2-3 · Destek e-posta adresi uygulamada hiçbir yerde görünmüyordu · **DÜZELTİLDİ**

- **Rota:** `/settings/subscription/manage` · **Viewport:** tümü
- **Kullanıcı etkisi:** Yükseltme ve iptal talepleri **yalnızca** `mailto:` bağlantısıyla yapılabiliyordu. Kullanıcının sistemde kayıtlı bir posta istemcisi yoksa (masaüstü Chrome'da yaygın) tıklama **hiçbir şey yapmıyor ve hiçbir geri bildirim vermiyor** — kullanıcı iptal talebi gönderdiğini sanıp beklemeye başlıyor. `SUPPORT_EMAIL` sabiti uygulama genelinde hiçbir yerde metin olarak gösterilmiyordu (`grep`: yalnızca `config/contact.ts` içinde).
- **Dosya:** `frontend/src/pages/SubscriptionManage.tsx:146-149`

---

### P2/P3 — Raporlanan, kodlanmayan bulgular

Aşağıdakiler doğrulandı fakat **bilinçli olarak düzeltilmedi** (gerekçeler belirtilmiştir).

| # | Sev | Rota | Bulgu | Neden kodlanmadı |
|---|---|---|---|---|
| R-1 | P2 | `/register` | **Placeholder'lar etiketi tekrar ediyor.** `placeholder={t(field.label)}` — her alanda "Şirket Adı / Şirket Adı". Bilinen UX anti-pattern; 320px'te sayfayı gereksiz uzatıyor. Üstelik i18n'de **kullanılmayan iyi placeholder'lar var**: `subdomainPlaceholder`="sirketadi", `passwordPlaceholder`="En az 8 karakter kullanın". | `Register.test.tsx:91-96` bu davranışı **açıkça sözleşme olarak** doğruluyor. Bilinçli bir tasarım kararı olabilir; testi bozmak yerine karar sizde. |
| R-2 | P1 | `/register` | **"Alt Alan Adı" alanı hiç açıklanmıyor.** Yeni bir SaaS kullanıcısı subdomain'in ne olduğunu, hangi URL'i üreteceğini bilmiyor. Geri bildirim yalnızca hata anında (`subdomainPattern`). Ayrıca **müsaitlik kontrolü yok** — `subdomainChecking`/`subdomainAvailable`/`subdomainTaken` anahtarları 11 locale'de hazır ama hiç kullanılmıyor. | Yardım metni + canlı müsaitlik kontrolü yeni bir özellik; kapsam kararı sizin. **En yüksek değerli sıradaki iyileştirme budur.** |
| R-3 | P1 | `/register` | **Tüm kayıt hataları tek jenerik mesaja düşüyor.** `catch { setError(t('register.failedToast')) }` — "subdomain kullanımda" dahil her hata "Kayıt başarısız. Lütfen tekrar deneyin." oluyor. Kullanıcı neyi düzelteceğini bilemeden döngüde kalıyor. | Backend `SUBDOMAIN_TAKEN` durumunda bilinçli olarak `202` döndürüyor (hesap varlığını sızdırmama). Bunu gevşetmek **güvenlik kararıdır** — ürün sahibinin kararı. |
| R-4 | P2 | Yasal (TR) | **Türkçe hukuki metinde İngilizce/iç terim sızıntısı:** `checkout`×11, `workspace`×7, `export`×7, `subscription`×4, `inventory`×4, `evaluation`×3, `chargeback`×2, `login session`×1, **`enrollment`×1**. Özellikle "bekleyen **enrollment** ve bekleyen **subscription**" ifadesi doğrudan veri modeli adlarını kullanıcıya gösteriyor. ("Merchant of Record" bilinçli bir hukuk terimi, sorun değil.) | Talimat: *"Legal metinlerin hukuki anlamını keyfî biçimde değiştirme... yalnız sunum sorunlarını düzelt."* 40+ hukuki dizeyi yeniden yazmak hukukçu incelemesi gerektirir. |
| R-5 | P2 | `/access-management` | **1440px'te tablo yerine mobil kart düzeni görünüyor.** Responsive kırılım `2xl:` (Tailwind varsayılanı **1536px**) ve `tailwind.config.js`'te `screens` override'ı yok. Yani en yaygın dizüstü genişliğinde (1440) admin, veri yoğun tabloyu değil yığılmış kartları görüyor. | Kırılımı `xl:`e çekmek görsel bir yeniden düzenlemedir; ölçülü tasarım kararı gerektirir. |
| R-6 | P2 | `/settings/subscription/manage` | **Fiyatlar vergi uyarısı olmadan gösteriliyor.** Landing'de "Vergiler: ...vergiler dahil değildir." belirgin şekilde var; uygulama içinde "€149/ay" yalnız başına duruyor. Kanonik `publicClaims` ise "applicable taxes are excluded" diyor. Yüzeyler arası ticari tutarlılık eksiği. | Ticari/hukuki ifade kararı. Tek i18n anahtarıyla çözülür; onayınızla eklerim. |
| R-7 | P2 | `/settings/subscription` | **`aiAssists` limitsizken (fair use) boş ilerleme çubuğu çiziliyor.** `maxAiAssists === null` olduğunda yüzde `null` olup çubuk %0 genişlikte kalıyor; kullanıcı "hiç kullanmadım" veya "ölçülemiyor" diye okuyabiliyor. Limit yokken çubuk hiç çizilmemeli. | Küçük ama görsel karar; `UsageCard` sözleşmesini etkiliyor. |
| R-8 | P2 | `/settings/subscription` | **`CANCELED` durumunda hiçbir yönlendirme yok.** Uyarı bandı yalnızca `EXPIRED`/`PAST_DUE`/`SUSPENDED` için çiziliyor; `subscription.action.CANCELED` anahtarı yok. İptal edilmiş abonelikte kullanıcı ne yapacağını bilmiyor. | Yeni i18n anahtarı + ticari metin kararı. |
| R-9 | P2 | `/settings/subscription/manage` | **Düşürme (downgrade) yolu yok.** `availableUpgradeOffers` yalnızca yukarısını listeliyor. Complete → Core isteyen müşteri sayfada hiçbir seçenek bulamıyor; tek görünen yol tam iptal. Sayfa başlığı "Aboneliği yönet" olduğu için beklenti karşılanmıyor. | Ticari politika kararı. |
| R-10 | P2 | i18n | **Kullanılmayan ("ölü") anahtarlar ürün sözleşmesiyle çelişiyor.** 11 locale'de duruyor ama hiçbir kod yolundan render edilmiyor: `register.feature1` = **"Sınırsız bakım kayıtları"** (plan kısıtı: *"must not use `unlimited`"*), `register.beta.*` = **"Kayıt davet üzerinedir / kapalı beta"** (self-service canlıyken doğrudan çelişki), `register.companyPlaceholder` = **"Neryth Denizcilik A.Ş."**, `feature3`="sörvey", `feature4`="Filo sağlık özeti" (denizcilik-özel; çok sektörlü sözleşmeye aykırı). | **Kullanıcıya görünmüyorlar** (render edilmiyorlar), bu yüzden canlı ihlal değiller. Ama biri bu anahtarları kullandığı anda sözleşme kırılır. Temizlik önerilir — onayınızla 11 locale'den silerim. |
| R-11 | P3 | `/tr/fiyatlandirma/` | **Tablo kaydırma bölgesinin `aria-label`'ı iki dili birleştiriyor:** `"Paket karşılaştırma tablosu / Plan comparison table"`. Türkçe ekran okuyucu kullanıcısı Türkçeyi sonra İngilizceyi duyuyor. (Sayfada tek örnek.) | `L-tr`/`L-en` span tekniği **attribute'larda çalışmıyor**; düzgün düzeltme `build.mjs`'e locale-farkında token mekanizması eklemeyi gerektiriyor. P3 için kapsam aşımı. |
| R-12 | P3 | i18n | **es ve pt'de eksik aksan:** `auth.noAccount` = `"No tiene cuenta?"` (→ `"¿No tiene cuenta?"`), `"Nao tem conta?"` (→ `"Não tem conta?"`). Bu anahtarları giriş sayfasında artık kullanıyoruz. | Bu denetimin dil kapsamı TR/EN editoryal + diğerlerinde anahtar/placeholder/taşma. Onayınızla düzeltirim. |
| R-13 | P3 | `/admin/registrations` | **Boş durum filtre farkındalığı yok.** `admin.registrations.empty` hem "hiç kayıt yok" hem "filtreye uyan yok" için aynı; filtre aktifken temizleme yönlendirmesi verilmiyor. Ayrıca mobil kartta kayıt tarihi hiç yok (kayıt izleme sayfasının birincil bağlam alanı). | Küçük içerik/hiyerarşi kararı. |
| R-14 | P3 | `/register` 320px | **Dil seçici logonun üstüne biniyor.** `fixed top-4 end-4` konumundaki ~180px genişliğindeki seçici, 320px'te ortadaki logoyu örtüyor. Logo dekoratif olduğu için işlev kaybı yok. | Kozmetik. |
| R-15 | P3 | i18n | **`{{count}}` çoğul varyantı yok.** `subscription.manage.userLimit` vb. `count` ile çağrılıyor ama tek biçim mevcut; ru/ar gibi çoğul kuralı zengin dillerde çekim yapılmıyor. Ayrıca `storageLimit` ham `{{count}}` basıyor (10240 → "10.240" yerine). | Tutarlı biçimde tüm locale'lerde aynı; kırık değil, eksik incelik. |

### Bilinçli tasarım kararı — kusur değil

- **Koyu tema:** `/login`, `/register`, `/verify-email` `prefers-color-scheme: dark` altında açık kalıyor. `index.css:1070` yorumu bunu açıkça belirtiyor: *"AUTH PAGES — always Light Nordic (v7.5)"*. Tutarlı uygulanmış, yarım-koyu bozuk durum yok.
- **`Enterprise` backend varsayılanı `maxUsers: 999`** (`planDefinitions.ts:35`) iken katalog `'contract'` diyor ve landing "Sözleşmeye göre" gösteriyor. Kullanıcıya yanlış bir şey gösterilmiyor; 999 yalnızca sipariş formunun ezdiği bir varsayılan.
- **Dev ortamında Türkçe çeviri önbelleği:** `neryth-i18n-v1` Cache Storage + `fetch(..., {cache:'force-cache'})` dev'de eski locale bundle'ını tutuyor. **Üretimde sorun değil** — `new URL('./locales/tr.json', import.meta.url)` Vite build'inde içerik-hash'li aset URL'ine dönüşür, yeni sürüm yeni URL üretir ve `primeLocaleCache` eskileri budar. Yalnızca yerel doğrulamayı zorlaştırdı (§6'da not edildi).

---

## 4. Referans Ekran Görüntüsündeki Sorunların Durumu

Belirtilen dosya (`/var/folders/.../Ekran Resmi 2026-08-24 11.45.36.png`) **mevcut değildi** — klasör var ama boş (`total 0`). Bu nedenle bildirilen 4 sorun **kaynak ve DOM üzerinden** doğrulandı. **Dördü de düzeltilmiş durumda** (bu denetimden önce, mevcut çalışmanızda):

| Bildirilen sorun | Durum | Kanıt |
|---|:--:|---|
| "Erişim rolü" ifadesi | ✅ Çözülmüş | `accessManagement.accessRole` TR: **"Hesap yetkisi"** (EN: "Account permission") |
| "Operasyonel rütbe" ifadesi | ✅ Çözülmüş | `accessManagement.operationalRank` TR: **"Personel görevi"** (EN: "Personnel duty") |
| Ham `LAST_ACTIVE_ADMIN_REQUIRED` kodu | ✅ Çözülmüş | `AccessManagement.tsx:254-263` `denialReasonLabel()` kodu insan cümlesine çeviriyor. Kod string'inin **tüm kod tabanındaki tek geçtiği yer** karşılaştırma satırı (`:256`); hiçbir render yolunda görünmüyor. TR: *"Bu hesabın yetkisini değiştirmeden veya hesabı kapatmadan önce başka bir yönetici ekleyin."* |
| Mobil kartta boş alanların yer kaplaması | ✅ Çözülmüş | `AccessManagement.tsx:989-991` — `operationalRank` boşken hücre `hidden ... 2xl:table-cell` ile mobil kartta tamamen gizleniyor |
| Davet/güvenlik bilgisi yoğunluğu | ✅ Büyük ölçüde çözülmüş | `invitationPresentation()` durum başına tek etiket + tek açıklama üretiyor; `SUBMITTING`/`QUARANTINED` durumlarında yeniden gönder/uzlaştır kontrolleri bilinçli olarak gizleniyor |

⚠️ Bu satırlar **kaynak + birim testi** doğrulamasıdır. Ekranda görsel teyit için §7.1 gerekiyor.

---

## 5. Uygulanan Değişiklikler

### 5.1 P0 — Doğrulama yeniden gönderme akışı

`/verify-email` sayfasının `expired` ve `unavailable` durumlarına, backend'in hazır uç noktasını kullanan bir yeniden gönderme formu eklendi:

- **Yeni API metodu:** `authAPI.resendVerification({ email, subdomain, turnstileToken })` → `POST /register/resend-verification`. Payload anahtarları backend'in `RESEND_KEYS` kümesiyle (`email`, `subdomain`, `turnstileToken`) birebir; uygulamanın mevcut `api` istemcisi üzerinden gittiği için CSRF başlığı otomatik ekleniyor.
- **Form:** e-posta + çalışma alanı kodu + Turnstile (kayıt sayfasındaki `PublicTurnstile` deseninin aynısı, aynı action ile). Doğrulama kuralları kayıt formuyla aynı regex'leri paylaşıyor; subdomain gönderilmeden önce küçük harfe normalize ediliyor.
- **Güvenlik sözleşmesi korundu:** onay mesajı **koşullu** — *"Bekleyen bir kayıt eşleşirse yeni doğrulama e-postası kuyruğa alındı."* Hesabın/çalışma alanının var olduğunu asla doğrulamıyor. Hata durumunda Turnstile token'ı sıfırlanıp widget yenileniyor (token yeniden kullanımı engelleniyor).
- **`already-used` durumunda form bilinçli olarak gösterilmiyor** — o senaryoda doğru eylem giriş yapmaktır, yeniden göndermek değil. `RESENDABLE_STATES` bunu açıkça kodluyor.

### 5.2 Kod değişiklikleri

| Dosya | Değişiklik |
|---|---|
| `frontend/src/services/api/auth.ts` | `ResendVerificationRequest` / `ResendVerificationResponse` tipleri + `authAPI.resendVerification()` |
| `frontend/src/pages/VerifyEmailResult.tsx` | Yeniden gönderme durumu, gönderim işleyicisi, `RESENDABLE_STATES` ve form render bloğu |
| `frontend/src/pages/Login.tsx` | `/register` bağlantısı (mevcut `auth.noAccount` + `auth.signUp` anahtarlarıyla); `contactAdmin` satırı ikincil bağlama alındı ve hardcoded İngilizce fallback kaldırıldı |
| `frontend/src/App.tsx` | `ProtectedRoute` bootstrap hata yakalayıcısındaki `active` kapısı kaldırıldı (sonsuz yükleme düzeltmesi) |
| `frontend/src/components/TrialBanner.tsx` | `daysLeft === null` kontrolü (0. gün düzeltmesi); CTA → `subscription.manageAction`; kapatma butonuna `aria-label` + `type="button"` + 44×44px alan |
| `frontend/src/pages/Register.tsx` | Onay kutusu erişilebilir adı tam görünür metni yansıtacak şekilde; yasal bağlantılara `target="_blank" rel="noopener noreferrer"`; `name` alanı 2 kolona yayıldı |
| `frontend/src/pages/admin/AdminRegistrations.tsx` | Ham `planCode` → `t(planNameKey(...))` |
| `frontend/src/pages/SubscriptionManage.tsx` | Destek e-posta adresi görünür/seçilebilir metin olarak eklendi |
| `frontend/src/i18n/locales/{11}.json` | +6 `verifyEmailResult.resend*` anahtarı; +1 `subscription.manage.supportEmailNote`; `trial.expired` terminolojisi "deneme/trial" → "değerlendirme/evaluation" hattına hizalandı (11 dilde) |
| `scripts/landing/templates/legal.mjs` | Dekoratif bölüm numaralarına `aria-hidden="true"` (başlık + TOC) |
| `scripts/landing/v61-source/pages/pricing.html` | Türkçe yarım çeviriler düzeltildi (Adil kullanım / envanter, satın alma, gelişmiş raporlar / dışa aktarma / oturum açılamaz ve aktif çalışma alanı) |
| `landing_page/**` (30 dosya) | Kaynaklardan `npm run build:landing` ile **yeniden üretildi** — elle düzenlenmedi |

### 5.3 Test değişiklikleri

| Dosya | Değişiklik |
|---|---|
| `frontend/src/pages/VerifyEmailResult.test.tsx` | **+2 yeni test:** (1) süresi dolan bağlantı yeniden gönderme formu sunuyor, API'yi normalize edilmiş subdomain ile çağırıyor ve koşullu onay gösteriyor; (2) kullanılmış bağlantı yeniden gönderme **sunmuyor**, girişe yönlendiriyor |
| `frontend/src/pages/Register.test.tsx` | Onay kutusu arama adı `LEGAL_CONSENT_NAME` sabitine çevrildi — artık erişilebilir adın **her iki belgeyi de** içerdiğini doğruluyor (2 çağrı yeri) |

> **Şeffaflık notu:** `Register.test.tsx`'te bir iddiayı değiştirdim. Bu bir testi "eskimiş" diye geçmek değil — eski iddia (`name: 'register.acceptLegal'`) tam olarak P1-3'teki kusuru sözleşmeye bağlıyordu. Yeni iddia daha güçlü: erişilebilir adın görünür metnin tamamını içermesini zorunlu kılıyor.
> Buna karşılık `Register.test.tsx:91-96`'daki **placeholder iddialarına dokunmadım** ve ilgili UX bulgusunu (R-1) düzeltmek yerine raporladım, çünkü orada test bilinçli bir tasarım kararını kodluyor olabilir.

### 5.4 Sınırlara uyum

- ❌ Commit / stage / stash / push / deploy **yapılmadı**
- ❌ `git reset` / `git clean` / `git checkout --` **kullanılmadı**
- ❌ Ana checkout `/Users/kaantufan/Desktop/neryth` **hiç açılmadı**
- ❌ Veritabanı **değiştirilmedi**; giriş bilgisi **tahmin edilmedi**
- ❌ Yeni bağımlılık **eklenmedi** (yalnızca mevcut Phosphor ikonları ve design system sınıfları)
- ❌ Hardcoded kullanıcı metni **eklenmedi** (tüm yeni metin i18n üzerinden, 11 dilde)
- ❌ `landing_page/**` elle **düzenlenmedi** (kanonik build ile üretildi)
- ✅ Kirli çalışma ağacındaki 108 dosyanın tamamı korundu; yalnızca yukarıdaki dosyalara **ekleme** yapıldı

---

## 6. Öncesi / Sonrası Kanıt

### P0-1 · `/verify-email` accessibility tree

**Öncesi** — tek eylem, çıkmaz:
```
region
  status
    heading "Doğrulama kullanılamıyor"
    generic "Bu bağlantı geçersiz, süresi dolmuş veya daha önce kullanılmış..."
    link "Girişe Git" href="/login"
```

**Sonrası** — kurtarma yolu mevcut:
```
region
  status
    heading "Doğrulama kullanılamıyor"
    generic "Bu bağlantı geçersiz, süresi dolmuş veya daha önce kullanılmış..."
    link "Girişe Git" href="/login"
  region                                      ← YENİ
    heading "Yeni doğrulama bağlantısı isteyin"
    generic "Kayıt olurken kullandığınız e-posta adresini ve çalışma alanı kodunu girin..."
    form
      label "E-posta Adresi" / textbox type="email"
      label "Alt Alan Adı"   / textbox type="text"
      button "Yeni bağlantı gönder" type="submit"
```

> **Doğrulama notu:** Tarayıcıda yeni başlık/buton metinleri **İngilizce** göründü. Bu bir çeviri eksiği değil — dev sunucusundaki `neryth-i18n-v1` Cache Storage + `cache:'force-cache'` eski `tr.json` kopyasını tutuyor. Sunucudan taze çekildiğinde anahtarların Türkçe karşılıkları mevcut (`fetch('/src/i18n/locales/tr.json',{cache:'no-store'})` → `"resendTitle": "Yeni doğrulama bağlantısı isteyin"` doğrulandı) ve strict parity 11 dilde geçiyor. Üretim build'inde locale URL'leri içerik-hash'li olduğu için bu durum oluşmaz.

### P1-1 · `/login` (1440×900)

**Öncesi:** Giriş kartının altında yalnızca `"Erişim için yöneticinizle iletişime geçin"`; `Login.tsx` içinde `/register` string'i yok.
**Sonrası (ekran doğrulaması):** `"Hesabınız yok mu? Kayıt Ol"` satırı görünür; ölçülen değerler → `href="/register"`, kontrast **7.75:1** (AA/AAA geçer), 14px.

### P1-3 / P1-4 · `/register` DOM ölçümü (sonrası)

```json
{
  "legalCheckboxAriaLabel": "Zorunlu belgeleri kabul ediyorum: Koşullar ve Gizlilik Bildirimi",
  "legalLinks": [
    { "text": "Koşullar",          "target": "_blank", "rel": "noopener noreferrer" },
    { "text": "Gizlilik Bildirimi", "target": "_blank", "rel": "noopener noreferrer" }
  ],
  "nameFieldColSpan": "span 2 / span 2",
  "nameWidth": 510, "emailWidth": 510
}
```
Öncesinde `legalCheckboxAriaLabel` yalnızca `"Zorunlu belgeleri kabul ediyorum:"`, bağlantılarda `target` **yoktu**, `nameWidth` ise `emailWidth`'in yarısıydı (ragged grid).

### P1-2 · `ProtectedRoute` (öncesi, canlı yakalandı)

```json
{ "state": { "isAuthenticated": false, "hasUser": false, "hasToken": false },
  "path": "/access-management", "h1": "Yükleniyor..." }
```
Oturum tamamen boşken sayfa `/login`'e yönlendirmek yerine `PageLoader`'da kilitli kaldı.

### P2-1 · `/tr/fiyatlandirma/` — üretilmiş çıktı taraması (sonrası)

```json
{ "remainingEnglishLeaks": [],
  "turkishFixesPresent": ["Adil kullanım",
                          "envanter, satın alma, gelişmiş raporlar",
                          "dışa aktarma",
                          "oturum açılamaz ve aktif çalışma alanı"] }
```
`/en/pricing/` regresyon kontrolü: İngilizce metinler yerinde, **Türkçe sızıntı yok** (`turkishLeak: false`).

### P2-2 · Yasal başlık markup (sonrası)

```html
<h2><span class="n" aria-hidden="true">01</span>1. Kapsam ve sorumlu taraf</h2>
```
TOC bağlantılarında da `aria-hidden="true"` doğrulandı.

### Fiyat/limit doğruluğu (regresyon yok)

Landing tablosu ↔ kanonik katalog ↔ backend zorlaması üçlüsü tutarlı:

| Paket | Landing "Toplam kullanıcı" | Katalog (kullanıcı/tesis × tesis) | Backend `planDefinitions.maxUsers` |
|---|:--:|:--:|:--:|
| Evaluation | 2 | 2 × 1 = 2 | 2 |
| Core | 10 | 5 × 2 = 10 | 10 |
| Complete | 30 | 15 × 2 = 30 | 30 |

Fiyatlar da katalogdan türetiliyor (Core €149 yıllık / €179 aylık, Complete €249 / €299) ve `PAID_CHECKOUT_ENABLED = false`, tüm `checkoutUrl` değerleri `null`.

---

## 7. Test / Build / Lint Sonuçları

Tümü değişikliklerden **sonra** çalıştırıldı.

| Komut | Sonuç |
|---|---|
| `npm --prefix frontend test -- --run` | ✅ **154 dosya, 2743 test geçti, 1 atlandı** (baseline 2741 → +2 yeni resend testi) |
| `npm --prefix frontend run build` | ✅ `built in 4.48s` · **exit 0** |
| `npm --prefix frontend run lint` | ✅ Temiz (çıktı yok) · exit 0 |
| `npx tsc --noEmit` (frontend) | ✅ Temiz |
| `node scripts/check-i18n-parity.js --strict` | ✅ **11 locale × 2996 aktif anahtar · missing=0, extra=0, empty=0** |
| `npm run check:i18n-leak` | ✅ `No i18n sector leaks found` |
| `npm run test:landing:unit` | ✅ **193 test geçti, 0 başarısız** |
| `npm run test:landing` (Playwright) | ✅ **138 test geçti** (1.4 dk) |
| `npm run check:landing-release` | ✅ `LANDING RELEASE: GO` |
| `node scripts/landing/seo-check.mjs landing_page` | ✅ `PASS (26 sayfa, 26 sitemap URL)` |
| `node scripts/landing/performance-budget.mjs landing_page` | ✅ `PASS (HTML 8417B, CSS 19703B, JS 3422B Brotli)` |
| `git diff --check` | ✅ Temiz (whitespace hatası yok) |

**Kırılan test yok.** Değiştirilen tek iddia `Register.test.tsx`'teki onay kutusu adı olup gerekçesi §5.3'te açıklanmıştır — kusuru sabitleyen bir iddia daha güçlü bir iddiayla değiştirilmiştir, atlanmamıştır.

---

## 8. Kalan Riskler

### 8.1 🔴 Blokan — Korumalı sayfalar tarayıcıda doğrulanmadı

`/access-management`, `/personnel`, `/settings/subscription`, `/settings/subscription/manage`, `/admin/registrations` yalnızca kaynak + birim testi düzeyinde denetlendi. Tarayıcıdaki oturumun süresi dolmuştu (refresh → 401) ve talimat gereği kimlik bilgisi tahmin edilmedi.

**Tamamlamak için:** Oturumun **Claude Code Browser panelinde** açılması gerekiyor — bu panel kendi Chrome profilinizden ayrı bir profildir, dolayısıyla kendi tarayıcınızda yaptığınız giriş buraya yansımaz. Panelde `http://127.0.0.1:4175/login` adresinden ADMIN olarak giriş yapıldığında beş rotayı üç viewport ve iki dilde doğrulayıp bu raporu güncelleyebilirim. Özellikle görsel teyit bekleyenler: §4'teki referans-ekran düzeltmeleri ve R-5 (1440px'te kart vs tablo).

### 8.2 🔴 Blokan — Yasal metinler hukukçu incelemesinden geçmedi

Plan belgesi bunu zaten bir sürüm kapısı olarak tanımlıyor. Bu denetimde ek olarak dikkat çeken noktalar (**hiçbiri değiştirilmedi**):

- Gizlilik Bildirimi'nde veri sorumlusu iletişim adresi bir **kişisel Gmail adresi** (`support.neryth@gmail.com`). KVKK/GDPR başvuru kanalı olarak kurumsal bir alan adı beklenir.
- Sayfa **iki gerçek kişiyi adıyla ve rolüyle** yayımlıyor (veri sorumlusu "Neryth / Kaan Tufan / Türkiye", statü "Bireysel işletmeci"). Bireysel işletme için doğru olabilir, ancak KVKK/GDPR yükümlülük dağılımı açısından teyit gerektirir.
- R-4'teki İngilizce/iç terim sızıntısı hukuki metnin Türkçe okunabilirliğini düşürüyor.

### 8.3 🟡 Orta

- **R-2 (subdomain açıklaması ve müsaitlik kontrolü yok)** kayıt hunisindeki en yüksek terk riski. i18n anahtarları hazır bekliyor; ürün kararı sizin.
- **R-3 (jenerik kayıt hatası)** güvenlik gereksinimiyle kullanılabilirlik arasında gerçek bir gerilim. Şu anki denge güvenlikten yana ve bilinçli görünüyor; ancak "subdomain kullanımda" senaryosunda kullanıcı gerçekten sıkışıyor.
- **R-10 (ölü i18n anahtarları)** bugün zararsız fakat "Sınırsız bakım kayıtları" ve "kayıt davet üzerinedir" metinleri bundle'da duruyor. Temizlenmeleri önerilir.
- **P0-1 düzeltmesi canlı uçtan uca denenmedi.** Uç nokta CSRF korumalı ve uygulamanın kendi istemcisi üzerinden gitmesi gerekiyor; DB'ye yazmamak için canlı prob yapılmadı. Bunun yerine API çağrı şeklini doğrulayan birim testi yazıldı. Mailpit'li tek seferlik bir uçtan uca deneme (plan Task 4) tavsiye edilir.

### 8.4 🟢 Düşük

- R-6, R-7, R-8, R-9, R-11 – R-15 kalite/incelik seviyesinde; hiçbiri görevi engellemiyor.

---

## 9. Canlıya Çıkış Önerisi

**Öneri: henüz çıkmayın — iki kapı açık.**

Kod tarafı sağlam durumda: bulunan tek P0 düzeltildi, sekiz P1 kapatıldı, tüm zorunlu kapılar (test, build, lint, i18n parity, i18n leak, landing unit + e2e + release + SEO + performans, `git diff --check`) yeşil. Fiyat, limit ve ödeme sınırı sözleşmeleri kanonik kaynakla birebir tutuyor; abonelik akışı sahte kesinlik üretmiyor.

Çıkmadan önce sırasıyla:

1. **Korumalı sayfaları tarayıcıda doğrulayın** (§8.1). Browser panelinde giriş yapmanız yeterli; kalan beş rotayı üç viewport ve iki dilde tamamlayıp raporu güncellerim.
2. **Yasal metinleri hukukçuya okutun** (§8.2) — bu zaten planın kapısı. Veri sorumlusu iletişim adresi ve kişi adlarının yayımlanması özellikle sorulmalı.
3. **Doğrulama akışını Mailpit ile bir kez uçtan uca koşun** — özellikle yeni yeniden gönderme yolunun rate-limit ve hedef-bağımsızlık davranışı gerçek SMTP ile teyit edilsin.
4. **R-2'ye karar verin** (subdomain yardım metni + müsaitlik kontrolü). Bu, kayıt tamamlama oranını en çok etkileyecek tek iyileştirme.
5. **R-10'u temizleyin** — onayınızla ölü anahtarları 11 locale'den kaldırırım.

Bu beş madde kapandığında değerlendirmem `APPROVE`'a döner.

**Bu oturumda deploy, commit, stage veya push yapılmamıştır. Canlıya çıkış kararı sizindir.**
