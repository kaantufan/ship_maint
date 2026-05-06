# Neryth — Rakip Analizi & Tasarım Denetimi Raporu

> **Amaç:** Neryth'in 40 sayfalık tenant arayüzünü, sektörünün en olgun rakipleriyle (MaintainX, Limble, UpKeep, Fiix, eMaint, Helm CONNECT, SAP PM, IBM Maximo) sayfa-sayfa karşılaştırarak Claude Design'da yapılacak yeniden tasarımın yol haritasını oluşturmak.
>
> **Tarih:** 4 Mayıs 2026 — V6 (facility-level sectors) mimarisi aktif
> **Yazar:** Tasarım denetimi seansı, Kaan onayı ile
> **Çıktı:** Bu rapor → sayfa bazlı pilot tasarım sırası → Claude Design `neryth-app` projesinde uygulama
> **Önceki ders:** 3 Mayıs revert — disiplinli pilot, tek sayfa onay, "AI slope" yasağı

---

## İçindekiler

1. [Yönetici Özeti](#1-yönetici-özeti)
2. [Metodoloji](#2-metodoloji)
3. [Tasarım İlkeleri & "AI Slope" Yasağı](#3-tasarım-i̇lkeleri--ai-slope-yasağı)
4. [Benchmark Seçimi & Gerekçesi](#4-benchmark-seçimi--gerekçesi)
5. [Sayfa Aile Haritası](#5-sayfa-aile-haritası)
6. [Bölüm 1 — Auth Ailesi (5 sayfa)](#6-bölüm-1--auth-ailesi-5-sayfa)
7. [Bölüm 2 — Onboarding Ailesi (3 sayfa)](#7-bölüm-2--onboarding-ailesi-3-sayfa)
8. [Bölüm 3 — Pano (Dashboard) Referans Notu](#8-bölüm-3--pano-dashboard-referans-notu)
9. [Bölüm 4 — Tesisler & Filo (3 sayfa)](#9-bölüm-4--tesisler--filo-3-sayfa)
10. [Bölüm 5 — Bakım Emirleri & Bakım & Checklist & SLA (5 sayfa)](#10-bölüm-5--bakım-emirleri--bakım--checklist--sla-5-sayfa)
11. [Bölüm 6 — Envanter & Tedarikçi & Satın Alma (5 sayfa)](#11-bölüm-6--envanter--tedarikçi--satın-alma-5-sayfa)
12. [Bölüm 7 — Personel (1 sayfa)](#12-bölüm-7--personel-1-sayfa)
13. [Bölüm 8 — Manuel & Bilgi Tabanı (1 sayfa)](#13-bölüm-8--manuel--bilgi-tabanı-1-sayfa)
14. [Bölüm 9 — Uyumluluk & Sertifika & Survey (8 sayfa)](#14-bölüm-9--uyumluluk--sertifika--survey-8-sayfa)
15. [Bölüm 10 — Raporlar (1 sayfa)](#15-bölüm-10--raporlar-1-sayfa)
16. [Bölüm 11 — Ayarlar & Hesabım (2 sayfa)](#16-bölüm-11--ayarlar--hesabım-2-sayfa)
17. [Bölüm 12 — Pricing & 404 (2 sayfa)](#17-bölüm-12--pricing--404-2-sayfa)
18. [Final Sentez — Pilot Sırası & Tasarım Sistemi Etkisi](#18-final-sentez--pilot-sırası--tasarım-sistemi-etkisi)

---

## 1. Yönetici Özeti

Neryth, 11 sektörü destekleyen çok-kiracılı bir CMMS SaaS — **denizcilik kökeninden, endüstriyel/altyapı pazarına genişlemiş**. V6 mimarisi şirket-seviyesinden tesis-seviyesine geçirildi: aynı şirket içinde bir denizcilik tesisi, bir üretim tesisi ve bir enerji tesisi yan yana yaşayabiliyor.

**Bu raporda 40 sayfa, 14 aile altında karşılaştırılıyor.** Her aile için: (a) Neryth'in mevcut hâli, (b) rakiplerin baskın UX paterni, (c) Neryth'e özel ihtiyaçlar (sektör, V6, RBAC), (d) "AI slope" yasağı altında uyarılar, (e) somut tavsiyeler.

**Üç kritik bulgu:**

- **CMMS pazarı paterndaş ama görsel olarak farklılaşmış.** MaintainX/Limble/UpKeep aynı temel akışları (WO list → kanban → detay drawer) farklı dilde anlatıyor. Neryth'in kendi dilini bulması, paterni değil yüzeyi farklılaştırmasıyla mümkün — Pano S11'de yaptığımız gibi.
- **Neryth'in tek doğal silahı: çok-sektörlü tek arayüz.** Hiçbir rakip 11 sektörü tek üründe sunmuyor. MaintainX manufacturing-odaklı, Helm CONNECT denizcilik-odaklı, SAP PM enterprise-odaklı. Neryth'in tasarım sisteminde "sektör adaptasyonu" first-class olmalı (sektör badge, terminoloji geçişi, modül gizleme).
- **"AI Slope" tehlikesi gerçek.** Mor gradyan + sparkle ikon + glassmorphism şablonu, yarı CMMS yarı consumer-AI ürünü görünümü yaratır — ki bu Neryth'in operatöre güven vermesi gereken iş bağlamına ters. Cyan accent + sade industrial yüzey + amaçlı motion, doğru yön.

**Çıktı sırası önerisi (özet, detayı Bölüm 18'de):**

İlk pilot: **Bakım Emirleri (WorkOrders + WorkOrderDetail)**. Sebep: en zengin patern havuzu (list/kanban/calendar/detail-drawer/komentler/attachments/checklist), bu sayfa onaylandığında 14 sayfada tekrar eden tüm component'ler şekillenir. İkinci dalga: Tesisler + Envanter + Personel (CRUD trio). Üçüncü dalga: Compliance + Sertifika + Survey (sektör-bağımlı). Son: auth/onboarding/settings/pricing.

---

## 2. Metodoloji

**Kapsam dışı:** `god-dashboard/` (admin platform — ayrı ürün), `.kilo/worktrees/` (eski branch), `SensorDashboard.tsx` ve `DeviceManagement.tsx` (V6'da donanım out-of-scope).

**Kapsam içi (40 sayfa):** `frontend/src/pages/` altındaki tüm tenant sayfaları + `dashboard/panels.tsx` & `widgets.tsx` (Pano alt-component'leri).

**Karşılaştırma yöntemi:**
- Her sayfa ailesi için 3-5 rakipte aynı işlevi gören sayfayı taradım (resmi help center, mobile app store, capterra/getapp screenshot'ları, ürün sayfası video'ları).
- Paternleri **işlev bazında** ayrıştırdım (örn. "WO Listesi" = liste + filtre + grup-by + bulk action + create).
- "Tut/atma/geliştir" üçlüsü ile her paterni Neryth bağlamında değerlendirdim.

**Tutmanın kriteri:** patern endüstride standart hâline gelmiş (örn. WO için Kanban). Atma kriteri: rakip-spesifik veya "AI slope" riskli (örn. magic-wand AI write button). Geliştirme: Neryth'in çok-sektörlü mimarisine adapte edilmiş hâli.

**Veri kaynakları:**
- MaintainX Help Center (help.getmaintainx.com)
- Limble docs + Apple App Store / Google Play screenshots
- UpKeep / Fiix / eMaint — Capterra, GetApp, SelectHub karşılaştırma yazıları
- Helm CONNECT — helmoperations.com modül sayfaları
- SAP PM, IBM Maximo — enterprise CMMS literatürü, Limble karşılaştırma blogları
- Neryth — `frontend/src/pages/` kaynak kodu, hafıza dosyaları, S11 Pano referansı

**Sınırlamalar:** Bazı rakiplerin enterprise sürümlerine ekran görüntüsü erişimi yok; davranışı help docs'tan çıkarsadım. Helm CONNECT detayı public sources ile sınırlı (B2B, paywall arkası demolar).

---

## 3. Tasarım İlkeleri & "AI Slope" Yasağı

### 3.1 Neryth Tasarım İlkeleri (S11 Pano ve hafıza notlarından)

| İlke | Açıklama |
|------|----------|
| **Token-first custom CSS** | Default Tailwind utility (`bg-blue-500`) yasak. CSS değişkenleri (`--color-accent`, `--surface-elev-1`) → semantic class (`.kpi-card`, `.wo-row`). |
| **Cyan accent, kalibre kullanım** | Cyan #06b6d4 ailesi sadece **etkileşim ve önem** için. Yüzey, metin, border kendi nötr tokenlarında. |
| **Light default, dark koşullu** | Operatör çoğunlukla light'ta çalışır. Dark deneyim eşit kalitede ama varsayılan değil. |
| **Endüstriyel ton** | Tasarım operatöre güven vermeli — abartısız, sade, yoğun bilgi yoğunluğu kabul edilebilir. Consumer SaaS bouncy animasyonu yok. |
| **Mobile-first ihmal etmeden desktop-zengin** | Saha teknisyeni mobil, planlama masaüstü. İki cihaz da first-class. |
| **i18n öncelikli string** | Hardcoded TR/EN yok. Her label `t('namespace.key')`. RTL'e hazır layout (margin-inline). |
| **Sektör adaptasyonu first-class** | Aynı sayfa, aynı tesisin sektörüne göre farklı terminoloji + modül seti gösterir. Tasarım sistemi bunu hesaba katmalı. |

### 3.2 "AI Slope" Yasağı — Somut Liste

**Yasaklı görsel paternler:**

| Yasaklı | Neden |
|---------|-------|
| Mor → mavi → pembe gradyan | "AI ürünü" klişesi, CMMS güven hissini bozar. |
| `✨` sparkle / `⚡` lightning ikonu CTA'da | Magic / sihirli vaadi imâ eder, operatör beklentisi: deterministik araç. |
| Glassmorphism aşırı kullanımı (her kart blur) | Görsel yorgunluk + kontrast düşüşü → erişilebilirlik problemi. Sadece Pano'daki KPI kartları gibi **amaçlı** kullanılır. |
| Abstract floating particle/dot arka plan | Neryth'in işi somut: tesis, ekipman, iş emri. Soyut görsel kafayı dağıtır. |
| Default Tailwind palette spam (`bg-purple-500`, `bg-pink-400`) | Token sistemi var. Token kullanılır. |
| "Generated by AI" rozetleri | RAG cevabı bile "Manuel kaynaklı" şeklinde çerçevelenir. Bkz. Bölüm 8. |
| Bouncing/spring animasyonlar | Endüstriyel ton ile uyumsuz. Motion var ama tek-yönlü ve kısa (`120ms` ease-out). |
| Generic dashboard skeleton (Vercel/Supabase template'i) | Pano S11 zaten orijinal yön. O dilde devam. |
| Emoji-heavy CTA'lar | Profesyonel ton bozulur. |

**İzinli AI imâsı:** RAG chat baloncuğunda *küçük* bir model rozeti (örn. "Manuel'den (3 atıf)") gibi **bilgi etiketi**. AI'nın görsel olarak değil, **kaynaklarıyla güvenilir** olduğu vurgulanır.

### 3.3 Beklenen Yüzey Diline Yön

- **Yüzey rengi:** soğuk-nötr beyaz/koyu (ne mavi-yeşil tinted ne de saf gri).
- **Tipografi:** Inter veya benzeri sans, 14px gövde, 13px liste-yoğun, 28-32px sayfa başlığı. Variable font, weight 400-600 arası kullanım.
- **Shadow:** cyan-tinted "glass" shadow sadece interactive kartlarda (Pano KPI kartı gibi). Liste satırı ve form input'larda flat.
- **Border-radius:** 8px varsayılan, 12px kart, 16px modal. 4px küçük rozetler.
- **Spacing:** 4px grid. Liste satırı yüksekliği desktop 44px, mobile 56px (touch target).

---

## 4. Benchmark Seçimi & Gerekçesi

| Benchmark | Neden seçildi | Hangi sayfalarda referans | Hangi sayfalarda zayıf |
|-----------|---------------|---------------------------|-----------------------|
| **MaintainX** | Pano S11 hibridinde zaten ana referans. Modern web + mobile, manufacturing-leaning ama generic CMMS gücü yüksek. List/Table/Calendar/To-Do view birlikte. | WO, Pano, PM, parça, raporlar, varlık | Sektör çeşitliliği (sadece manufacturing/facility), denizcilik dili yok |
| **Limble** | Mobile-first DNA. KOBİ pazar dilinde. QR/foto akışı çok temiz. | WO mobil, parça envanteri, asset detail | Enterprise compliance, sertifika, survey zayıf |
| **UpKeep** | Standardize template gücü, kullanıcı dostu çekirdek. | Onboarding, checklist template, raporlar | Görsel dil "okay" — özgünleştirme şart |
| **Fiix** | Industrial dil + multi-site dashboard. Tasarımı yaşlı ama bilgi mimarisi sağlam. | Multi-site fleet, asset hierarchy | Görsel dil dated — referans alınmaz, mimari alınır |
| **eMaint** | Compliance odağı, custom field zenginliği. | Compliance, custom certificate fields | Modern UX yok |
| **Helm CONNECT** | Denizcilik-özel sertifika + inspection workflow. Neryth'in maritime kökeni için kritik. | Sertifika, Survey, Inspection (denizcilik tesisi) | Sadece maritime — diğer sektörlere transfer sınırlı |
| **SAP PM** | Enterprise functional location hierarchy, work order types, completion confirmation. | Asset hierarchy, WO type taxonomy | UX legacy SAP — sadece bilgi mimarisi |
| **IBM Maximo** | Asset management & SLA escalation derinliği. | SLA, asset criticality, work prioritization | Çok kompleks — Neryth'e abstract'lanır |

**Yan referans (CMMS dışı, generic patern için):**
- **Linear** — Settings tabs, command palette (Ctrl+K), boş durum
- **Stripe** — Pricing sayfası (beta lock'lu olsa da yapı için)
- **Vercel** — 404 sayfası ton
- **Notion** — multi-tab settings, modal edit

---

## 5. Sayfa Aile Haritası

| # | Aile | Sayfa sayısı | Sayfa dosyaları | Öncelik |
|---|------|--------------|-----------------|---------|
| 1 | Auth | 5 | Login, Register, ForgotPassword, ResetPassword, EmailVerification | DÜŞÜK (son dalga) |
| 2 | Onboarding | 3 | Onboarding, FacilitySetup, MyFacilities | ORTA (sektör girişi kritik) |
| 3 | Pano | 1 | Dashboard (+ panels, widgets) | **REFERANS — S11 onaylı** |
| 4 | Tesisler & Filo | 3 | Facilities, FacilityDetail, FleetDashboard | YÜKSEK (V6 omurgası) |
| 5 | Bakım Emirleri & Bakım & Checklist & SLA | 5 | WorkOrders, WorkOrderDetail, Maintenance, Checklists, SLAs | **EN YÜKSEK (ilk pilot)** |
| 6 | Envanter & Tedarikçi & Satın Alma | 5 | Inventory, Suppliers, PurchaseOrders, Create, Detail | YÜKSEK (CRUD trio) |
| 7 | Personel | 1 | Personnel | YÜKSEK (RBAC matris) |
| 8 | Manuel & Bilgi Tabanı | 1 | Manuals | ORTA (RAG bağlantılı) |
| 9 | Uyumluluk & Sertifika & Survey | 8 | Compliance, ComplianceDetail, Certificates, CertificateCreate, CertificateDetail, Surveys, SurveyCreate, SurveyDetail | ORTA (sektör-bağımlı) |
| 10 | Raporlar | 1 | Reports | ORTA |
| 11 | Ayarlar & Hesabım | 2 | Settings, MyAccount | DÜŞÜK |
| 12 | Pricing & 404 | 2 | Pricing (beta lock), NotFound | DÜŞÜK |

**Toplam: 40 sayfa.**

> İlerleyen bölümler her aileyi 4 alt-başlıkta açar: **(A) Mevcut Neryth durumu**, **(B) Rakiplerde baskın patern**, **(C) Neryth-özel ihtiyaçlar**, **(D) Tavsiyeler & Claude Design'a girdi**.

---

## 6. Bölüm 1 — Auth Ailesi (5 sayfa)

**Kapsam:** `Login.tsx`, `Register.tsx`, `ForgotPassword.tsx`, `ResetPassword.tsx`, `EmailVerification.tsx`

### 6.A Mevcut Neryth durumu

**Login (`Login.tsx`):**
- İki sütunlu layout: solda feature billboard (Shield / Real-time reporting / Smart maintenance), sağda form kartı.
- Cloudflare Turnstile entegre (CAPTCHA).
- `usePublicBranding()` hook'u ile tenant özel logo/bg image (white-label hazır).
- Sağ üst `LanguageSelector` (11 dil bundle, 6 aktif).
- Form: `identifier` (email veya kullanıcı adı), şifre, "şifremi unuttum" link, "Hesap oluştur" link.
- Görsel dil: koyu arka plan gradyan (`from-slate-950 via-slate-900 to-slate-950`), motion animasyonlu giriş, Phosphor duotone ikonları.
- S0-T2 fix uygulanmış: post-logout autofill leak önleyici `reset()` mount'ta.

**Register (`Register.tsx`):**
- **BETA LOCK aktif** — self-serve register kapalı, sadece davet üzerinden onboarding.
- Tek kart: kilit ikon (amber), "Request beta access" mailto CTA, "I already have an account" → /login.
- Backend `POST /api/register` 403 + `REGISTRATION_DISABLED` kodu ile reddediyor.
- Tam form `Register.tsx.full` dosyasında saklanıyor; beta sonrası geri açılacak.

**ForgotPassword / ResetPassword / EmailVerification:**
- Auth ailesinin standart üyeleri.
- Login ile aynı görsel dil (slate gradient, blur kart).
- Form alanları minimal (email / yeni şifre / token).

### 6.B Rakiplerde baskın patern

| Rakip | Login layout | Register | Sektör seçimi auth'ta? |
|-------|--------------|----------|-----------------------|
| **MaintainX** | Tek sütun, ortalanmış kart, beyaz arka plan + minimal pattern. Mobil-öncelikli ton. | Self-serve açık, ekibe davet sonra. | Hayır — sektör seçimi onboarding wizard'ında. |
| **Limble** | Tek sütun ortalanmış, friendly mavi-beyaz, "Get started in 2 minutes" CTA. | Self-serve, e-posta ile başla. | Hayır — sonra. |
| **UpKeep** | Tek sütun, marketing-leaning, ürün ekran görüntüsü split. | Self-serve + 14-day trial. | Hayır. |
| **Fiix** | Enterprise-tonu, sade beyaz, "Schedule a demo" baskın. | Daha çok lead-form. | Hayır. |
| **Helm CONNECT** | B2B paywall — public register yok. Sadece login. | Yok (sales kontak). | Yok. |
| **SAP PM / Maximo** | Enterprise SSO. Native register UX zayıf. | Yok. | Yok. |
| **Yan referans (Linear/Stripe)** | Tek sütun, magic-link + Google SSO öncelikli. | Self-serve, 30 saniye. | N/A. |

**Patern özeti:**
1. **Tek-sütun ortalanmış kart** modern CMMS'de standart hâle gelmiş. İki-sütun "feature billboard" daha çok 2018-2020 dönemi.
2. **Self-serve register** B2B olmayanlarda standart, B2B enterprise'da "request demo" form.
3. **Sektör seçimi auth'ta yapılmaz** — onboarding'e bırakılır (kullanıcı önce kayıt olur, sonra şirketini kurar).
4. **CAPTCHA** sadece şüpheli login'de tetiklenir (Turnstile, hCaptcha) — ana akışta görünmez. MaintainX bu modeli kullanıyor.

### 6.C Neryth-özel ihtiyaçlar

- **White-label hazır branding.** `usePublicBranding()` zaten var; tenant-özel logo/login bg image desteği korunmalı.
- **Beta lock korunmalı.** Pricing'de Coming Soon kaydedildiği gibi, register kilitli kalır. Davet akışı: god dashboard'tan tenant + admin user create → invite email → ResetPassword token ile ilk şifre.
- **6 aktif dil + 11 sektör i18n.** TR varsayılan kullanıcının çoğunluğu. Login feature billboard'unda terminoloji nötr olmalı (denizcilik diline kayma yok).
- **Multi-tenant subdomain.** Login form opsiyonel `tenantSubdomain` (memory: subdomain optional fix). UI bu seçeneği gizli ama mevcut tutar.
- **AI slope yok.** Login'de "AI-powered" badge yok, sparkle ikon yok. Feature listesi: Shield (security) + BarChart (reporting) + Wrench (maintenance) — endüstriyel.

### 6.D Tavsiyeler (Claude Design'a girdi)

| # | Tavsiye | Sebep |
|---|---------|-------|
| 1 | **Login layout'unu iki-sütundan tek-sütun ortalanmış'a geçir.** Feature billboard kalksın. | Modern CMMS'in standart hâli; mobile parity (mobilde billboard zaten gizleniyor); branding image full-bleed background olarak kullanılabilir. |
| 2 | **Light default + amaçlı dark gradient.** Slate-950 koyu arka plan yerine tenant brand-bg image varsa onu kullan, yoksa light-modda subtle pattern (örn. çok hafif grid texture, %3 opacity). | Endüstriyel dil: operatör çoğu zaman light'ta. Şu anki koyu auth, app içiyle uyumsuz. |
| 3 | **Form input dilini token'a bağla.** `bg-slate-900/60 backdrop-blur-xl border border-slate-800` → `surface-elev-1` token + `border-default`. | Token-first ilkesi (3.1). |
| 4 | **Turnstile invisible mode.** Aktif çoklu başarısızlıkta görünür hâle gelsin. | Modern UX patern (MaintainX kullanıyor). |
| 5 | **SSO girişi placeholder.** Google + Microsoft butonlarına yer bırak (post-beta), şu an gizli. | Enterprise satışta SSO konuşulacak. |
| 6 | **Forgot/Reset/EmailVerify aynı şablon.** "Status card" patterni: ikon + başlık + 1-2 cümle + CTA. Login ile aynı surface tokens. | DRY, tasarım sistemi. |
| 7 | **Register sayfası amber→cyan'a kaydır.** Şu an amber (beta lock vurgusu), ama branding cyan. Lock ikon cyan/100 background, amber yazı tonu kalabilir info-warn olarak. | Renk paletinde tutarlılık. |
| 8 | **Language selector kart üstüne çıksın.** Şu an sağ-üst absolute. Mobil küçük ekranda kart kenarına yapışsın. | Mobile fit. |
| 9 | **"Hold your facility tag" ipucu kaldır.** Şu an `identifier` placeholder belirsiz. Net: `E-posta` + (opsiyonel) `Kullanıcı adı`. | Cognitive load azalt. |

**Claude Design pilot'una input:**
- Auth ailesinin tek bir surface dili olsun (Login → Register/Forgot/Reset/EmailVerify aynı kart, farklı içerik).
- Marketing image overlay opsiyonel — branding hook'tan gelirse göster.
- 1 kart şablonu, 5 farklı durum (state).

---

## 7. Bölüm 2 — Onboarding Ailesi (3 sayfa)

**Kapsam:** `Onboarding.tsx` (ilk kullanıcı wizard'ı), `FacilitySetup.tsx` (ek tesis ekleme wizard'ı), `MyFacilities.tsx` (kullanıcının erişebildiği tesisler listesi).

### 7.A Mevcut Neryth durumu

**Onboarding (`Onboarding.tsx`) — 5 adım:**
1. **Welcome** — selamlama kartı, `Sparkles` ikonu, "Let's start" CTA.
2. **Sector** — `SectorPicker` component (11 sektör chip seçimi).
3. **First Facility** — form (name, identifier, flag), seçilen sektörle birlikte create.
4. **Team** — opsiyonel, ekip davet.
5. **Done** — "Demo data yükle" + "Dashboard'a git" CTA.

Slide animasyonları framer-motion ile, step indicator üstte (8px daire + 6-12px line).

**FacilitySetup (`FacilitySetup.tsx`) — 3 adım:**
1. **Sector** — `SectorPicker`.
2. **Details** — name, identifier, flag.
3. **Review** — `SectorPresetPreview` ile hangi modüllerin aktif olacağını göster.

V6'nın "facility-level sector" mimarisinin somut tezahürü: aynı şirketin farklı tesisleri farklı sektörde olabilir.

**MyFacilities (`MyFacilities.tsx`):**
- Kullanıcının erişebildiği tesislerin listesi (RBAC: facility-assigned).
- Sektör badge, facility identifier, "Switch to this facility" aksiyonu.
- Facility store ile `currentFacility` context'i set edilir.

### 7.B Rakiplerde baskın patern

| Rakip | Onboarding adım sayısı | Sektör seçimi var mı? | Demo data seed | Multi-facility kavramı |
|-------|------------------------|----------------------|----------------|----------------------|
| **MaintainX** | 4-5 adım: workspace name → industry (dropdown, 8 seçenek) → invite team → first asset → first WO | Var ama tek (workspace level), 8 endüstri seçeneği | Yok (boş başlatır + sample template'ler) | Workspace tek-sektör; multi-site ENT plan'da |
| **Limble** | 3 adım hızlı: company info → first asset/WO → invite. "Get started in 2 minutes" vurgusu. | Hayır | Var (1-tıkla 5 örnek WO/parça) | Multi-site var ama setup'ta belirgin değil |
| **UpKeep** | 5-6 adım uzun: organization → industry → asset import (CSV) → user roles → first WO | Var, 12 endüstri seçeneği | Var (sample data toggle) | Multi-location, ENT plan'a kilit |
| **Fiix** | Sales-driven onboarding (consultant ile). Self-serve sıcak değil. | Sales tarafında belirlenir | Yok | Multi-site hierarchy ana özellik |
| **eMaint** | 7+ adım, custom field setup detaylı. Sales-supported. | Var (8 vertical) | Yok (template seçimi) | Multi-site ENT plan |
| **Helm CONNECT** | Sales-only, no self-serve onboarding | Maritime sabit | N/A | Vessel hierarchy first-class |
| **SAP PM / Maximo** | Implementation projesi (haftalar) | Functional location hierarchy setup | N/A | Multi-plant native |

**Patern özeti:**
1. **3-6 adım** modern CMMS'de standart. 7+ adım sales-supported ürünlerde. Neryth'in 5 adımı doğru zone'da.
2. **Endüstri seçimi var ama tek seviye** — Neryth'in V6 modeli (facility-level) **rekabette yok**. Bu USP.
3. **Demo data seed** Limble + UpKeep'te var, Neryth'te de var (`demoAPI.seedDemoData`). Korunsun.
4. **Step indicator** üstte yatay çizgi formu, modern CMMS'in tamamında benzer.
5. **"Skip"** seçeneği MaintainX'te yok, Limble'da var. Neryth'te var (sağ üst). Pro: kullanıcı hızlı geçer. Con: ilk facility eksik kalırsa app çalışmaz. Neryth'te facility yoksa zaten redirect var.

### 7.C Neryth-özel ihtiyaçlar

- **Facility-level sector USP'sini görsel olarak vurgula.** Onboarding'te "İlk tesis" adımında "İleride farklı tesisleriniz farklı sektörde olabilir" mikro-yazısı.
- **SectorPresetPreview** kritik. Hangi modüller aktif/inaktif olacak gösterimi, kullanıcıya değer iletir.
- **11 sektörlük SectorPicker.** Üzeri çok kalabalık olabilir; chip + emoji-yok + kategorize gerekebilir (denizcilik+aviation+transport bir grup, manufacturing+energy bir grup vs.).
- **Demo data önemli.** Kaan'ın demo data planı vardı (memory: project_neryth_todo_list). Onboarding'in son adımında "Boş başlat" + "Demo verisi ile başlat" iki yol.
- **TR varsayılan dil.** Wizard içindeki tüm hardcoded EN string'ler i18n'e taşınmalı (Welcome, "Let's Start", "Skip" vb. — şu an inline hardcoded).
- **MyFacilities kullanıcı için tesis-değiştirici.** Pano'daki facility-switcher dropdown'la tutarlı.

### 7.D Tavsiyeler

| # | Tavsiye | Sebep |
|---|---------|-------|
| 1 | **Onboarding 5 → 4 adıma indir.** Welcome + Team adımlarını birleştir veya Welcome'ı "Açılış banner" yap. Sector + Facility + Team(+Demo) + Done. | Modern benchmark 3-5 adım; 5'ten az daha hızlı algı. |
| 2 | **Step indicator daha görünür.** Şu an 8px daireler, mobil okunmuyor. 12-14px daire, label fontu 13px. Active step ring (Pano S11 tonunda cyan ring). | Erişilebilirlik + tasarım sistemi tutarlılığı. |
| 3 | **SectorPicker kategorize olsun.** 11 sektörü 3 grupta sun: **Endüstriyel** (Üretim, Enerji, Telekom, Tarım), **Lojistik & Hareketli** (Denizcilik, Havacılık, Lojistik), **Altyapı & Tesis** (Tesis, İnşaat, Su&Atık, Genel). Default kapalı, kategoriye tıkla aç. | 11 chip aynı anda göz yorar; mental model net. |
| 4 | **SectorPresetPreview wizard'ın 3. adımına entegre.** Şu an FacilitySetup'ta var, ana onboarding'de yok. Kullanıcı seçtiği sektörün hangi modülü açacağını görmeden ilerlemesin. | Beklenti yönetimi + sektör seçim güveni. |
| 5 | **Demo data toggle ana CTA olsun.** "Demo verisi ile başla" → tutorial mod açılır (5 örnek WO + 3 facility + 6 parça). "Boş başla" ikincil. | Yeni kullanıcı 0'dan veri girmez, demoya kapılır. |
| 6 | **Skip kaldır.** Onboarding zorunlu çünkü facility yoksa app çökmez. | UX tutarlılık. |
| 7 | **MyFacilities kart-grid layout.** Şu an liste — kart-grid daha iyi (sektör badge, son aktivite, şu anki rol). | Görsel hiyerarşi. |
| 8 | **FacilitySetup wizard'ı Onboarding ile aynı component'i paylaşsın.** İlk facility "Onboarding mode" (welcome banner + completion flag), ek facility "Quick mode" (3 adım). Kart shell + adım indicator + slide aynı. | DRY. |
| 9 | **AI slope yok kontrolü:** `Sparkles` ikonu Welcome'dan kalksın. "Hi, welcome to Neryth!" başlığı yeterli. | Bölüm 3.2 yasak listesi: sparkle iconu CTA'da. |
| 10 | **Animasyon `120ms ease-out`.** Şu an `0.2 cubic-bezier(0.4, 0, 0.2, 1)` zaten doğru. Korunsun. | Endüstriyel ton. |

**Claude Design pilot'una input:**
- Onboarding tek mock'a 5 step state'i ile + FacilitySetup 3 step state'i + MyFacilities kart-grid.
- SectorPicker'ın kategorize hâli mock'lansın.
- SectorPresetPreview detayı (modül listesi check/cross) görsel olarak şekillensin.
- Demo seed CTA'sının visual weight'i belirgin olsun.

## 8. Bölüm 3 — Pano (Dashboard) Referans Notu

**Kapsam:** `Dashboard.tsx`, `dashboard/panels.tsx`, `dashboard/widgets.tsx`

### 8.A Onaylı durum

S11 sprintinde MaintainX+B+E+G hibridi Claude Design'da **vanilla JS + custom CSS** ile üretilmiş, light-default + dark toggle çalışıyor. Token sistemi kurulmuş. Ana yerleşim:
- Üst KPI satırı (4 kart: cyan-tinted shadow, Açık WO / Geciken / Bu Hafta Tamamlanan / Genel Sağlık)
- Solda takvim widget'ı (mini ay görünümü + WO yoğunluğu)
- Ortada "Bugün" listesi + "Yaklaşan PM"
- Sağda 6 ek widget: Aktivite akışı, Top Risk Tesisler, Alarm panel, Hızlı Aksiyon Bar, Setup Checklist, AI Chat tetikleyici

### 8.B Bu sayfa diğer sayfalara ne miras bırakıyor?

| Pano S11 patern | Diğer sayfalara nasıl yansıyacak |
|-----------------|--------------------------------|
| KPI kart shell (cyan shadow + glass tint amaçlı) | WorkOrders, Inventory, Reports üst-band özetlerinde |
| List satır yüksekliği 44px desktop / 56px mobil | Tüm liste sayfaları (WO, Personnel, Suppliers, Manuals…) |
| Sağ panel widget kompozisyonu | FacilityDetail right rail, WorkOrderDetail comments+activity |
| Setup Checklist pattern | Onboarding tamamlanmadıysa diğer sayfaların üstünde "next step" banner |
| Hızlı Aksiyon Bar | Pano'da global, diğer sayfalarda contextual (WO listesinde "Yeni WO + Bulk action") |
| Light default, dark toggle | Tüm sayfalarda aynı toggle, aynı palet |

### 8.C Ne uyarlanacak (Pano dışındaki sayfalarda)

- KPI kartları üst-band'de **maks. 4** olsun. Pano'da 4 zaten optimum; diğer sayfalarda daha az olabilir (Inventory 3 KPI, Reports 0 KPI çünkü zaten chart yoğun).
- "Sağ panel" 2 kolonlu sayfalarda bir asistandır — WO detay'da activity + comment, Facility detay'da audit + assigned team. Pano'daki yoğunluğu (6 widget) **kopyalama**, sayfa amacına özel daralt.
- Pano *anasayfa* — diğer sayfalarda hızlı aksiyon bar **selection-aware** olur (seçili kayda göre değişir).

---

## 9. Bölüm 4 — Tesisler & Filo (3 sayfa)

**Kapsam:** `Facilities.tsx` (liste + CRUD), `FacilityDetail.tsx` (tek tesis görünümü), `FleetDashboard.tsx` (çoklu-tesis sağlık özet'i)

### 9.A Mevcut Neryth durumu

**Facilities (`Facilities.tsx`):**
- Liste sayfası, admin için CRUD modal'ı.
- `useTerminology()` hook'u: kullanıcının sektörüne göre "Facility" kelimesi → "Vessel" (denizcilik), "Plant" (üretim), "Site" (tesis) vb. dönüşür.
- ⚠️ **`FACILITY_CATEGORIES` hard-coded ve sadece denizcilik kategorileri** (Container Vessel, Tanker, Tugboat, vs.). V6'nın 11 sektörlü mimarisinde diğer sektörler için boşluk. Audit bulgusu — Bölüm 9.D'de tavsiye var.
- `SectorBadge` component'i her facility kartında sektörü gösterir.
- Form: name + identifier + flag (denizcilik flagı: bayrak ülkesi) + categoryId.

**FacilityDetail (`FacilityDetail.tsx`):**
- Tek tesis sayfası: header (sektör badge + name + identifier), tab'lar (Overview, Equipment, Maintenance, Documents, Settings), sağ rail (assigned team, last activity).
- Sektöre göre tab seti değişir (ör. denizcilik'te "Certificates" tab'ı görünür, üretim'de gizli).

**FleetDashboard (`FleetDashboard.tsx`):**
- Tüm tesislerin sağlık özet'i: KPI kartları (totalFacilities, overdueMaintenance, overallHealth) + health gauge per facility + alert listesi + comparison chart (recharts).
- Filter: all/critical/warning/good + search.
- View toggle: grid/chart.

### 9.B Rakiplerde baskın patern

| Rakip | Liste UX | Detail UX | Multi-site / Fleet |
|-------|----------|-----------|-------------------|
| **MaintainX** | Liste + filter sidebar (sol). "Locations" hierarchy: parent location → sub-location → asset. | Tab'lı (Details, Assets, Work Orders, Parts, Files). Sağ rail: assigned team. | Multi-location ENT plan'da, "Locations dashboard" KPI kartları ile. |
| **Limble** | Asset/Location list — kart-grid varyantı + liste varyantı toggle. QR kod tarama hızlı erişim. | Tek-sayfa scroll, "Asset health" gauge + work history timeline. | Multi-site var ama UX'te belirgin değil. |
| **UpKeep** | Liste + filter sidebar. Asset hierarchy ana mental model. | Tab'lı, photos prominent. | Multi-location ENT plan, basit. |
| **Fiix** | Asset hierarchy tree (sol panel) + detail (sağ). Industrial mental model. | Tab'lı, custom field zenginliği. | Multi-site ana özellik, hierarchy tree multi-level (Plant → Area → Line → Equipment). |
| **eMaint** | Liste + extensive filter, custom field bazlı kolonlar. | Tab'lı, custom field-heavy. | Multi-site ENT plan. |
| **Helm CONNECT** | Vessel list — kart-grid, vessel ikonu+isim+flag+status (operational/dry-dock/transit). | Vessel detail: certificate timeline + maintenance status + crew + voyage log. **Bu Neryth'in V6 maritime tesisleri için doğrudan referans.** | Fleet view: all vessels map + status board. |
| **SAP PM** | Functional location hierarchy tree (multi-level). | Tab'lı, technical place + equipment + measurement points. | Multi-plant, hierarchy first-class. |
| **IBM Maximo** | Asset/Location list — saved searches + columns config. | Tab'lı, asset criticality, downtime tracking. | Multi-site/multi-org ENT. |

**Patern özeti:**
1. **Hierarchy ana mental model.** SAP PM ve Fiix'te functional location tree solda, detay sağda. Modern CMMS (MaintainX/Limble) "flat list + parent reference" tercih ediyor — ama hierarchy-aware filtreleme var.
2. **Liste + Detail tab'lı** standart. Tab seti rakip-bağımsız: Overview, Assets, WO, Parts, Files, Settings.
3. **Fleet dashboard multi-site enterprise özelliği.** Helm CONNECT denizcilikte standart (tüm gemiler harita + status). Neryth'in `FleetDashboard.tsx` Helm'e en yakın; geliştirilmeye değer.
4. **Kart-grid vs liste toggle** Limble'da var, kullanıcı tercihi. Neryth'te şu an liste odaklı.
5. **Sektör badge** Neryth'in bence USP'si — rakiplerde yok çünkü tek-sektörlüler.

### 9.C Neryth-özel ihtiyaçlar

- **Çoklu sektör listesi.** Facilities sayfasında sektör filter chip-bar üstte (Tümü / Denizcilik 3 / Üretim 2 / Enerji 1 …). Rakiplerde bu yok.
- **Sektöre göre değişken form alanları.** `FACILITY_CATEGORIES` hard-coded denizcilik bug'ı: sektör seçildiğinde kategori listesi otomatik filtrelensin (denizcilik → vessel types, üretim → plant/factory/warehouse, enerji → power station/substation/wind farm…).
- **`useTerminology()` her yerde.** Liste başlığı "Tesisler" (denizcilik kullanıcısı için "Gemilerim", üretim için "Tesislerim"). Form label'ları, bulk action buton metinleri.
- **Facility-switcher Pano S11 ile tutarlı.** Sidebar veya header'da current facility chip + dropdown.
- **FleetDashboard sektör-mix gerçeği yansıtsın.** Tek şirketin denizcilik+üretim+enerji tesisleri varsa, comparison chart nasıl meaningful? Sektörel grup-by + sektör-içi normalleştirilmiş skor.
- **FacilityDetail tab seti dinamik.** Sektörün modüllerine göre tab'lar görünür/gizli (V6 facility feature gating).

### 9.D Tavsiyeler

| # | Tavsiye | Sebep |
|---|---------|-------|
| 1 | **`FACILITY_CATEGORIES` veri-driven yap.** Sector preset'inden kategori listesi al. `MARITIME → vessel types`, `MANUFACTURING → plant/warehouse/line`, vs. | V6 mimari uyumu; şu anki hard-code denizcilik leak'i. |
| 2 | **Facilities listesini kart-grid + liste toggle yap.** Default: kart-grid (sektör badge + name + identifier + son aktivite + sağlık skoru). | Helm CONNECT vessel cards + Limble pattern. Zengin görsel. |
| 3 | **Üst sektör chip-bar.** "Tümü" + sektör başına chip (count'lu). Çok sektörlü şirketin hızlı odaklanması. | USP'yi UX'e çıkar. |
| 4 | **FacilityDetail tab'ı `useFacilityFeatures()` ile gate'le.** Maritime'da Certificate tab'ı, manufacturing'de gizli. | V6 feature gating. |
| 5 | **FleetDashboard sektörel grup-by ekle.** "By Sector" toggle: comparison chart sektörlere ayrılır. | Multi-sector USP. |
| 6 | **Health gauge stilini Pano S11 KPI kartı ile tutarlı yap.** Cyan shadow tonu, ring stroke aynı. | Tasarım sistemi. |
| 7 | **Vessel/site harita view (sektör-bağımlı).** Maritime tesisleri için world map + AIS-like dot, üretim tesisleri için country map. Opsiyonel tab. | Helm CONNECT pattern; sektörel zenginlik. |
| 8 | **Bulk action bar.** Çoklu seçimde (`BulkActionBar` shared component zaten var, Audit S2-S5'te yapıldı): activate/deactivate/export. | Modern liste pattern. |
| 9 | **CSV import.** `CSVImportButton` shared component var. Facilities listesinde admin için aktif. | Onboarding'i hızlandırır. |
| 10 | **`FACILITY_CATEGORIES` denizcilik dilini at.** Şu an "Container Vessel, Tanker, …" hard-coded EN. i18n'e taşı, sektör başına grupla. | Bug kalitesinde. |

**Claude Design pilot'una input:**
- 3 sayfa, 3 farklı görsel öncelik:
  - **Facilities** liste/grid toggle — sektör-mix bir şirket için ideal görünüm
  - **FacilityDetail** tab'lı — denizcilik tesisi için maks tab seti, üretim tesisi için min set (gating'i göster)
  - **FleetDashboard** Helm CONNECT vessel board ilhamı + sektörel grup-by toggle
- Pano'dan KPI shell, list row, sağ rail patternini taşı.

## 10. Bölüm 5 — Bakım Emirleri & Bakım & Checklist & SLA (5 sayfa)

**Kapsam:** `WorkOrders.tsx`, `WorkOrderDetail.tsx`, `Maintenance.tsx`, `Checklists.tsx`, `SLAs.tsx`

> **Bu CMMS'in kalbi.** Pilot tasarımın ilk dalgası burada. Bir kez şekillenen liste-row, kanban-card, detail-drawer, activity-feed, comment-thread paternleri 14 sayfa boyunca tekrar eder.

### 10.A Mevcut Neryth durumu

**WorkOrders (`WorkOrders.tsx`):**
- View toggle: `list` / `kanban`. ✅ Zaten endüstri standardı.
- Filter set: search + status (DRAFT/OPEN/IN_PROGRESS/COMPLETED/CANCELLED) + type (PLANNED/CORRECTIVE/EMERGENCY) + priority (LOW/MED/HIGH/CRITICAL) + facility.
- StatusBadge component'i renk-kodlu (n-accent / n-warn / n-crit / n-ok tokens).
- AI özellikleri zaten entegre: **repeatAlert** (aynı parça için tekrarlanan WO uyarısı) + **techSuggestions** (en uygun teknisyen öneri skoru + sebepler). Tasarımda bu bilgi panelleri öne çıkartılmalı.
- Create modal: title, description, type, priority, scheduledDate, dueDate, estimatedHours, facility/system/part, assignedTo, notes, **inline checklist builder** (newChecklistItem state).
- `useTerminology()` ile sektör-özel terminoloji ("Work Order" → "Job", "Inspection", "Task" vb.).

**WorkOrderDetail (`WorkOrderDetail.tsx`):**
- Header: WO numarası + status + priority + type badge.
- Solda WO bilgileri, sağda activity/comments/attachments (Pano S11 sağ rail patterni).
- Inline checklist (her kalem checked/unchecked toggle).
- Status transition butonları (DRAFT→OPEN→IN_PROGRESS→COMPLETED).
- Tamamlanma sırasında running hours / mileage girişi tetikleniyor (V6 RUN-HOURS-FROM-WO event).

**Maintenance (`Maintenance.tsx`):**
- "Yapılmış bakım kayıtları" — WO tamamlandıktan sonra teknisyen detay girer.
- Workflow: technician submit → manager approve/reject (review). RBAC `canApprove(user)` kontrolü.
- Form: partId, performedDate+time, workDescription, notes, maintenanceTypeId, runningHoursReading.
- Photos uploader entegre (`PhotoUploader`).
- Filter: status (PENDING/APPROVED/REJECTED) + facility + search.

**Checklists (`Checklists.tsx`):**
- Reusable checklist template builder.
- WO oluşturulurken hazır template'ten kalemleri çekme akışı.

**SLAs (`SLAs.tsx`):**
- SLA tanım listesi: response time + resolution time + priority eşleşmesi.
- Audit Sprint A'da i18n + redirect fix yapıldı (memory: project_neryth_sprint_a_3may).

### 10.B Rakiplerde baskın patern

#### 10.B.1 Work Orders Liste

| Rakip | View modları | Filter | Bulk actions | Create akışı |
|-------|--------------|--------|--------------|--------------|
| **MaintainX** | List, Table, Calendar, **To-Do**, Kanban (Board) | Status, priority, assignee, asset, location, due date, custom | Status change, assign, archive | Inline create modal + template seç + asset bağla + procedure (checklist) ekle |
| **Limble** | List, Calendar, **Map (asset bazlı)** | Status, priority, assigned, asset hierarchy | Sınırlı | Mobile-first hızlı create (3 alan: title, asset, priority) |
| **UpKeep** | List, **Gantt**, Kanban | Standart + custom field | Var | Wizard-tarzı, çok alan |
| **Fiix** | List, Calendar, Schedule | Hierarchy bazlı + status | Industrial bulk | Form-heavy, custom fields |
| **eMaint** | List + saved searches + custom columns | Custom field | Var | Form-heavy, compliance fields |
| **Helm CONNECT** | Maintenance task list, vessel-grouped | Vessel, due date, certificate-bağlı | Vessel-bazlı | Inspection → otomatik task generation |
| **SAP PM / Maximo** | Order list, work pool | Equipment hierarchy + status | ENT bulk | Order type + functional location seç |

**Patern özeti:**
- **5 view modu var.** MaintainX'te en zengin set. Neryth şu an list+kanban — Calendar + To-Do (asıl bana atanan) + Table eklenebilir.
- **To-Do view** modern CMMS'de dominant: kullanıcı login olur, ana ekran kendisine atanan işler. Neryth'te bu ana ekran *Pano* — ama "Bana atanan" filtresi sticky olmalı.
- **Calendar view** PM (planlı bakım) için kritik. Maintenance.tsx'te yok şu an — eklenebilir.
- **Map view (Limble)** — asset coğrafi konumu. Denizcilik tesisleri için enterprise feature.

#### 10.B.2 Work Order Detail

| Rakip | Layout | Activity | Comments | Attachments | Checklist |
|-------|--------|----------|----------|-------------|-----------|
| **MaintainX** | Tek-sayfa scroll mobile, 2-col desktop. Sol: detay, sağ: Recent Activity feed (zamanl-sıralı, sistem + kullanıcı eylemleri karışık). | İnline activity (status change, edit, comment) — toggle ile filtre. | Tab veya inline thread (Comments tab). | Tab — photos prominent. | Procedure (template'tan), inline check, foto ekleme her item'a. |
| **Limble** | Mobil: tek-sayfa scroll, masaüstü: 2-col. | Activity feed kompakt. | Inline. | Inline thumbnail. | Inline check, foto ekleme. |
| **UpKeep** | Tab'lı (Details, Procedures, Activity, Comments, Files). | Tab. | Tab. | Tab. | Procedure tab — adım-adım wizard. |
| **Fiix** | Tab'lı, custom field-heavy. | Audit log tarzı. | Sınırlı. | Tab. | Inspection tab. |
| **eMaint** | Form-heavy detay. | Custom audit. | Tab. | Tab. | Custom. |
| **Helm CONNECT** | Maritime: detay + certificate refs + linked inspection. | Compliance audit log. | Inline. | Inline. | Inspection-driven. |

**Patern özeti:**
- **2-col desktop + 1-col scroll mobile** standart. Sağ rail **activity + comments tek thread** (MaintainX/Limble) **vs. tab'lı ayırma** (UpKeep/Fiix). Modern eğilim: tek thread.
- **Photo prominence** — saha teknisyeni foto + WO arkadaşı. Drawer/modal'da değil, detay sayfasında ana element.
- **Checklist inline** — adımlar görünür, tıkla check, opsiyonel foto her step'te (MaintainX/Limble paterni).

#### 10.B.3 Maintenance Performed Records (Bakım kayıtları)

Bu Neryth'in *kendine özel* sayfası — rakiplerde "WO tamamlandı" eylemi içinde gizli. Neryth'in approval workflow'u (technician submit → manager review) **enterprise CMMS davranışı** (Maximo'da mevcut, MaintainX'te yok).

#### 10.B.4 Checklists Template

| Rakip | Template builder | Reusable | Per-asset assign |
|-------|------------------|----------|------------------|
| **MaintainX** | "Procedure" sistemi — drag/drop step builder, photo/signature/numerical/yes-no field tipleri. | Çok güçlü, library oluştur. | Asset/WO type ile bağla. |
| **Limble** | Çoklu adım, basit. | Var. | Var. |
| **UpKeep** | Procedure builder, template gallery. | Var. | Var. |
| **Helm CONNECT** | Inspection forms — denizcilik standartlarına özel. | Fleet-wide deploy. | Vessel + form combination. |

**Patern:** Modern CMMS'in tamamı template + inline edit + step type'ları (yes/no, number, photo, signature). MaintainX en güçlü, Neryth'in checklist sistemi MaintainX paterni hedeflemeli.

#### 10.B.5 SLAs

| Rakip | SLA tanımı | Eskalasyon | Hesaplama |
|-------|-----------|------------|-----------|
| **MaintainX** | Priority bazında response/resolution time. | Auto-notification. | Business hours opsiyonel. |
| **UpKeep** | SLA per asset criticality. | Escalation chain. | Saatlik ölçüm. |
| **IBM Maximo** | SLA çok detaylı: contract bağlama, escalation matrix, business calendar, hold time. | Multi-step. | Sophisticated. |
| **eMaint** | Compliance odaklı. | Form-based. | Custom. |

**Patern:** Maximo en zengin — Neryth'in SLA sayfası bunu basitleştirilmiş hâliyle taşımalı. Audit'te zaten temel akış var.

### 10.C Neryth-özel ihtiyaçlar

- **AI öneri panellerinin görsel yeri.** `repeatAlert` (aynı parça tekrar arıza) + `techSuggestions` (skor+sebep) → WO create modal'da inline contextual cue olarak göster. *AI slope yok* — minimal, info-icon + cyan border, "Manuel kaynaklı" gibi açıklayıcı dil.
- **Maintenance approval workflow** UI'da net olsun. PENDING WO satırı manager'a görsel olarak farklı (sarı border-left + "Onayında" rozet).
- **Running hours integration.** WO complete sırasında running hours prompt — Pano S11'deki KPI patternine yakın bir mini-modal.
- **Sektör-özel WO type'ları.** PLANNED/CORRECTIVE/EMERGENCY üçlüsü temel — ama denizcilik'te "Inspection" + "Class survey" eklenebilir, üretim'de "Calibration" + "Lubrication" gerekebilir. `useFacilityFeatures()` ile genişletilebilir.
- **Checklist template + inline build paritesi.** Hem Checklists sayfasında merkezi template, hem WorkOrders create modal'da ad-hoc satır eklenebilir. İki akış birbirine bağlı.
- **SLA sayfası priority matrix görünümü.** Tablodan ziyade matrix (priority × type kesişimi).
- **Mobile-first WO list ve detail.** Saha teknisyeni telefondan kullanır; list satır mobil 56px touch target, detail tek-sayfa scroll, sağ rail mobilde alt'a kayar.

### 10.D Tavsiyeler

| # | Tavsiye | Sebep |
|---|---------|-------|
| 1 | **WorkOrders view modlarını 5'e çıkar:** List + Table + Kanban + Calendar + To-Do (Bana atanan). | MaintainX standart set. Calendar planlı bakım için zorunlu. To-Do default olabilir. |
| 2 | **Kanban kolonları status'ten oluşsun, drag-drop ile geçiş.** Görsel feedback: kart üzerine bırakıldığı kolona ait renk gölgesi. | Endüstri standardı (UpKeep, MaintainX, Zoidii). |
| 3 | **Liste satır 44px desktop / 56px mobil.** WO numarası + title + facility + assigned + dueDate + status + priority + type kompakt. Hover: solda 4px cyan border-left. | Pano S11 token'ları, dokunsal touch target. |
| 4 | **WO Detail 2-col desktop, scroll mobil.** Sağ rail: tek thread (Activity + Comments + Status changes karışık, filter chip'leri ile). Photos inline thumbnails (drawer içinde değil). | MaintainX/Limble dominant patern, mobil parity. |
| 5 | **Checklist inline her item için: text + opsiyonel foto + opsiyonel imza.** Step type'ları (yes/no, number, photo, signature, text) — MaintainX procedure paterni. | Sektör çeşitliliği için zenginlik gerek. |
| 6 | **AI öneri panelleri minimal contextual chip.** "🛈 Bu parçada son 30 günde 3 WO daha açıldı" + "[Geçmişe bak]" link. Cyan border, sparkle ikon yok. | AI slope yasağı + bilgi etiketi felsefesi. |
| 7 | **Create modal şablon-driven.** "Boş başla" + "Şablondan başla" (Checklists template'leri). Asset → otomatik checklist + suggested assignee + estimated hours önceden doldur. | UpKeep/MaintainX standart. |
| 8 | **Bulk action bar liste seçiminde aşağıdan yukarı slide-up.** `BulkActionBar` shared component zaten var. Aksiyonlar: assign, status change, add to schedule, archive, export. | Modern liste pattern. |
| 9 | **Calendar view month/week/day toggle + WO yoğunluğu heat-tone.** Pano S11 takvim widget'ından genişletilmiş hâli. | Planlı bakım için kritik. |
| 10 | **Maintenance sayfası "Onay bekleyen" üst-band tab'ı.** Manager'a default sorted: oldest pending first. PENDING kart görsel olarak farklı. | RBAC workflow görünür. |
| 11 | **SLA sayfası matrix view.** Y: priority (4 satır), X: type (3 sütun). Hücre: response/resolution süresi + escalation. | Bilgi yoğun + okunaklı. |
| 12 | **Checklists sayfası MaintainX procedure builder UX'i hedeflesin.** Drag-drop step listesi, sol pane step type seçimi, sağ pane preview. | Endüstri standart. |
| 13 | **Status badge ve priority badge tek `Badge` component'inde.** Token-driven (n-warn, n-crit, n-ok, n-accent). Tab içinde ve liste satırında aynı dil. | DRY tasarım sistemi. |
| 14 | **AI slope yasağı kontrolü:** "Generate WO with AI" buton yok. RepeatAlert ve techSuggestions sade info'da kalsın. | Bölüm 3.2 yasak listesi. |
| 15 | **Photo upload kompakt + drag-drop.** WO detail'de photo grid (3 sütun mobil, 4 sütun desktop), tıklayınca lightbox. | Mobil-first foto akışı. |

**Claude Design pilot'una input (en kritik bölüm):**
- 5 sayfa, 8+ alt-state mock'u:
  - **WorkOrders:** list view + kanban view + filter sidebar + bulk action bar + create modal (boş + template'tan)
  - **WorkOrderDetail:** desktop 2-col + mobile scroll + checklist inline + photo grid + activity thread + status transition flow
  - **Maintenance:** approval workflow (pending vs approved vs rejected satır görünümleri) + create modal + photo uploader
  - **Checklists:** template list + builder (drag-drop steps + step type selector + preview)
  - **SLAs:** matrix view + create/edit form
- Pano S11 token'larından devam — ama liste satırı ve detail layout'unun **bu pilot'ta** kesinleşmesi şart, sonraki sayfalar bunu kalıt alacak.

## 11. Bölüm 6 — Envanter & Tedarikçi & Satın Alma (5 sayfa)

**Kapsam:** `Inventory.tsx` (parça envanteri), `Suppliers.tsx`, `PurchaseOrders.tsx`, `PurchaseOrderCreate.tsx`, `PurchaseOrderDetail.tsx`

### 11.A Mevcut Neryth durumu

**Inventory:**
- Parça (part) listesi: name, partNumber, description, unit, currentStock, minimumStock, location, supplier.
- `StockLevelBar` component'i (Audit S2-S5'te eklendi): görsel stok-eşik göstergesi.
- Filter: lowStock + shortageOnly + search.
- Movement modal: IN/OUT/TRANSFER/ADJUSTMENT — basit form.
- Admin-only CRUD.

**Suppliers:**
- Standart CRUD: name, email, phone, address.
- Inventory'de supplierId seçimi için kaynak.

**PurchaseOrders:**
- 7 status: DRAFT → PENDING_APPROVAL → APPROVED → ORDERED → PARTIALLY_RECEIVED → RECEIVED + CANCELLED.
- Her status'a renk + ikon (FileText, Clock, CheckCircle, Truck, Package).
- Filter: status + supplier + search + facility (current facility default).
- Pagination (20/page).
- shadcn-tarzı `Card, Badge, Select, Input` component'leri (component dilinde diğer sayfalardan farklı, normalize edilmeli).

**PurchaseOrderCreate:**
- Multi-step form: supplier seç → line item ekle (parça + miktar + fiyat) → notes → save as draft veya submit for approval.

**PurchaseOrderDetail:**
- PO header + line items tablosu + status timeline + receive items akışı (PARTIALLY/FULLY).

### 11.B Rakiplerde baskın patern

#### 11.B.1 Inventory / Parts

| Rakip | Liste UX | Detail | Stock movement | Reorder logic | Barcode/QR |
|-------|----------|--------|----------------|---------------|-----------|
| **MaintainX** | Liste + table view, low-stock filter, color-coded stock bars. | Tab'lı (Details, Movement History, Linked WO, Vendors). | Inline + dedicated movement page. | Reorder threshold + auto-PO. | Barcode/QR scan native. |
| **Limble** | Liste + grid; QR kod ile barcode-scan ana akış. | Tek-sayfa scroll. | Inline. | Reorder alerts. | **Çok güçlü QR — saha kullanımı kalbi.** |
| **UpKeep** | Liste + filter. | Tab'lı. | Inline. | Reorder. | Var. |
| **Fiix** | Liste + multi-warehouse. | Tab'lı, multi-location stock. | Inline + transfer form. | Industrial reorder. | Var. |
| **eMaint** | Custom field-heavy. | Custom. | Custom. | Compliance reorder. | Var. |
| **SAP / Maximo** | Item master + storeroom + inventory transactions. | Tab'lı, çok kapsamlı. | Multi-step. | MRP entegrasyon. | Var. |

**Patern:**
- **Stock bar görselleştirme** (Neryth'in `StockLevelBar`'ı): rakiplerde de mevcut — tut.
- **QR/barcode mobil-öncelikli** Limble/UpKeep'te ana akış. Neryth: `QRScanButton` shared component zaten var (Audit S2-S5). Inventory'de prominently kullanılmalı.
- **Multi-warehouse / multi-location stock** enterprise feature. V6'da facility-level stock; ileride enterprise'a kayar.
- **Auto-reorder threshold** modern CMMS'in standardı. Neryth'te `minimumStock` var ama auto-PO trigger yok.

#### 11.B.2 Suppliers

| Rakip | Liste | Detail | Catalog | Performance metrics |
|-------|-------|--------|---------|--------------------|
| **MaintainX** | Liste + filter. | Tab'lı (Details, Parts supplied, POs, Documents). | Linked parts. | OTIF, lead time. |
| **Limble** | Sınırlı. | Basit. | Yok. | Yok. |
| **UpKeep** | Liste + contact. | Tab'lı. | Var. | Sınırlı. |
| **Fiix** | Detaylı. | Tab'lı. | Catalog. | Var. |
| **eMaint** | Compliance odaklı (W9, COI). | Custom. | Var. | Var. |
| **SAP / Maximo** | Vendor master. | Çok detaylı. | Comprehensive. | Çok detaylı (vendor scorecard). |

**Patern:**
- Modern CMMS'te supplier detail tab'lı (Details + Parts + POs + Documents).
- **Performance metrics** (OTIF, lead time, on-time delivery) Maximo'da, MaintainX'te basit. Neryth post-beta'ya bırakılır.
- **Compliance docs** (W9, sigorta sertifikası) eMaint'te zenginlik. Neryth Documents tab'ı yeterli.

#### 11.B.3 Purchase Orders

| Rakip | Status flow | Approval | Receive akışı | Three-way match |
|-------|-------------|----------|---------------|-----------------|
| **MaintainX** | DRAFT → PENDING → APPROVED → ORDERED → RECEIVED + CANCELLED. (Neryth ile aynı) | Multi-step approval (manager + admin chain). | Partial/full receive, photo. | Sınırlı. |
| **Limble** | Sınırlı. | Basit. | Var. | Yok. |
| **UpKeep** | Var. | Basit. | Var. | Yok. |
| **Fiix** | Çok detaylı. | Multi-level. | Multi-step. | Var. |
| **eMaint** | Compliance + audit trail. | Multi-step. | Var. | Var. |
| **SAP / Maximo** | Çok detaylı (PR → RFQ → PO → GR). | ENT approval workflow. | GR → IR. | Native 3-way. |

**Patern:**
- Neryth'in 7-status flow'u **MaintainX standardı ile uyumlu**. Tut.
- **Status timeline** PO detail'de görsel olarak şart (geçmiş+gelecek status'lar yatay yol).
- **Receive akışı partial + photo** modern CMMS'in standardı.
- **3-way match** (PO + GR + Invoice) enterprise — V6'ya bırakılır.

### 11.C Neryth-özel ihtiyaçlar

- **Sektör-özel parça kategorileri.** Denizcilik'te "spare/consumable/lubricant", üretim'de "raw material/sub-assembly", enerji'de "transformer/cable" vs. `useTerminology` ile.
- **Multi-facility stock visibility.** Bir parça birden çok facility'de stoklanıyorsa, listede "Toplam: 50 (3 facility)" özet'i + tıkla detay.
- **PO multi-facility delivery.** PO bir tedarikçiden, ama line item'lar farklı facility'lere gönderilebilir. V6 mimari fırsat.
- **PO PDF export.** Tedarikçiye e-mail için PDF — beta sonrası feature ama UI'da "Send PO" CTA.
- **QRScanButton** Inventory'de mobile primary. Saha teknisyeni telefondan tarar, parça bulunur.
- **Component normalizasyonu.** PurchaseOrders shadcn dilinde (`Card`, `Badge`, `Select`), diğer sayfalar custom token dilinde. Bir tek dile getir.

### 11.D Tavsiyeler

| # | Tavsiye | Sebep |
|---|---------|-------|
| 1 | **Inventory liste + grid toggle.** Default liste; grid kart-bazlı (parça resmi + ad + stock bar + min/cur stock + reorder badge). | MaintainX/Limble pattern. |
| 2 | **Stock bar görselini Pano S11 ile tutarlı yap.** Aynı cyan/warn/crit token rampa. | Tasarım sistemi. |
| 3 | **QRScanButton üst sağ, mobile primary aksiyon.** Liste filter chip'lerinin yanında. | Saha kullanımı. |
| 4 | **Movement modal'a "Hızlı Sayım" tab'ı.** Cyclic count desteği — işletme operasyonu için kritik. | Audit-ready. |
| 5 | **Stock alert üst-band.** Kritik stok parçaları (X parça eşik altında) sayfa üstünde dismissable banner. | Acil aksiyon ihtiyacı. |
| 6 | **Suppliers detail sayfası ekle (post-beta).** Tab'lı — şu an sayfa olarak yok, sadece liste + modal. | Backlog'a not. |
| 7 | **PurchaseOrders status timeline.** PO detail'de en üstte yatay step-bar (DRAFT → PENDING → APPROVED → ORDERED → PARTIALLY → RECEIVED). Tamamlanan adımlar cyan, aktif olan ring'li, gelmemiş gri. | UX standartı. |
| 8 | **PO line item tablosu inline-edit.** Miktar/fiyat değişikliği status PENDING'de inline edit, sonrası read-only. | Form UX. |
| 9 | **Receive flow modal'da partial + foto.** "Ne kadar geldi? Foto ekle?" — saha gerçeği. | Modern CMMS. |
| 10 | **Component dili tek.** PurchaseOrders shadcn `Card/Badge/Select` → custom token component'lerine geçir. | DRY. |
| 11 | **Approval butonları RBAC'a göre görün.** PENDING_APPROVAL'da sadece `canApprove(user)` Approve+Reject görür. | RBAC görsel. |
| 12 | **PO PDF preview component'i (post-beta backlog).** `ReportPreviewModal` shared component zaten var. | Senidiğin var. |
| 13 | **Currency + locale.** TR'de TRY, EN'de USD (tenant ayarından). i18n'e bağla. | Multi-tenant gerçek. |
| 14 | **Inventory low-stock filter "Eşik altı" (15 parça)" — count'lu chip.** | Görsel acil bilgi. |
| 15 | **AI slope yok kontrolü:** "Auto-suggest reorder quantity with AI" buton yok. minimumStock + son 30 gün ortalama tüketim deterministik hesap. Cyan info-icon ile "Önerilen miktar: 25 (son 30 gün ortalaması)" yeterli. | Bölüm 3.2. |

**Claude Design pilot'una input:**
- 5 sayfa, ana state'ler:
  - **Inventory:** liste + grid + create modal + movement modal + low-stock alert banner + QR scan CTA mobile
  - **Suppliers:** liste + create modal (post-beta detail sayfası backlog)
  - **PurchaseOrders:** liste + filter + status timeline (detail'de) + create wizard + receive modal
- Pano S11 + WO pilot'tan miras alınan token + list-row + sağ rail.

---

## 12. Bölüm 7 — Personel (1 sayfa)

**Kapsam:** `Personnel.tsx`

### 12.A Mevcut Neryth durumu

- Liste: name, email, rank, role, assignedFacilities, status (active/pending invite).
- 6 role: SUPER_ADMIN > ADMIN > MANAGER > TECHNICIAN > VIEWER > REQUESTER.
- Multi-facility assign — kullanıcı birden çok tesise atanabilir; non-admin sadece atandıkları tesisleri görür.
- `CredentialsModal` — yeni user create edildiğinde ilk şifre + username gösterilir (one-time).
- `InlineEdit` — rank/role inline değişebilir.
- `useUndoToast` — delete sonrası undo (5sn).
- Bulk delete + selection store (Audit S2-S5'in `BulkActionBar`'ı).
- Audit'te bug çıkmıştı: rol-elevation kontrol, self-elevate blok (memory: project_neryth_uxui_full_audit_complete).

### 12.B Rakiplerde baskın patern

| Rakip | Role yönetimi | Multi-site assign | Invite flow | Bulk |
|-------|---------------|-------------------|-------------|------|
| **MaintainX** | 4 role (Admin/Editor/Limited/Viewer/External). Workspace-level. | ENT plan. | Email invite + magic link. | Var. |
| **Limble** | 5 role. Site-level assign. | Var. | Email invite. | Var. |
| **UpKeep** | 4 role + custom permission set. | Multi-location. | Email invite. | Var. |
| **Fiix** | RBAC + custom permission. | Multi-site. | Email invite. | Var. |
| **eMaint** | Compliance role + group. | Çoklu. | Email invite. | Var. |
| **SAP / Maximo** | ENT IAM, security group. | Native multi-org. | SSO/SAML. | ENT bulk. |

**Patern:**
- **5-6 role hiyerarşisi** standart. Neryth 6 doğru zone'da.
- **Multi-site/facility assign** modern CMMS'in tamamında var.
- **Magic link invite** MaintainX standartı. Neryth'te email + ilk şifre — modern olmaz, **magic link / set-password link'e geçiş** post-beta.
- **Role matrix view** — kim hangi facility'de hangi rolü tutuyor? Big org için zorunlu. Limble + UpKeep'te var.

### 12.C Neryth-özel ihtiyaçlar

- **Rank ↔ Role ayrımı.** Neryth'te `rank` = denizcilik kıdem (Captain/Chief/Engineer), `role` = RBAC izin. Bu ikilik korunsun.
- **6 role hiyerarşisi görsel.** Üst-üste rozetler değil, "elevation" görsel: SUPER_ADMIN'in altında ADMIN, vs.
- **Self-elevate blok.** UI'da role select alanında kullanıcı kendi rolünden yüksek seçemez. Görünüm: disabled options + tooltip "Sadece üst rol bunu yapabilir".
- **Pending invite status.** Davet gönderilmiş ama kabul edilmemiş kullanıcılar görsel olarak farklı (silik + saat ikonu + "Davet gönderildi, 3 gün önce").
- **Facility assign matrix.** Bir kullanıcı x tesis matrisi — tek-kullanıcı edit'te checkbox listesi yetmez, **fleet-wide rol matris view** ekle (post-beta backlog).

### 12.D Tavsiyeler

| # | Tavsiye | Sebep |
|---|---------|-------|
| 1 | **Liste row 64px.** Avatar + name + email + rank chip + role chip + facility chips (max 3 + "+N more") + status. | Bilgi yoğun ama okunaklı. |
| 2 | **Avatar yer tutucu — ad baş harfi monogramı.** Cyan tonu (token'dan), AI-render avatarsız. | AI slope yasağı. |
| 3 | **Role chip renk tokenı:** `n-crit` SUPER_ADMIN/ADMIN, `n-accent` MANAGER, `n-text-sub` TECHNICIAN/VIEWER/REQUESTER. | Bilgi hiyerarşisi. |
| 4 | **InlineEdit role/rank için aynı dropdown component.** | DRY. |
| 5 | **Pending invite kartı silik + clock ikon + "Hatırlat" CTA.** | UX clarity. |
| 6 | **CredentialsModal — kopyala butonu + "Bu pencereyi kapatınca tekrar göremezsiniz" uyarısı.** | Güvenlik UX. |
| 7 | **Bulk action bar:** assign facility, change role (sadece izinli olanlar), deactivate, delete. | Modern. |
| 8 | **Facility assign — searchable multi-select.** Çok tesisli şirketlerde dropdown kullanılmaz hâle gelir. | Ölçeklenebilirlik. |
| 9 | **Self-elevate blok görünür.** Disabled option + tooltip. | RBAC eğitim. |
| 10 | **Magic-link invite (post-beta).** Şu an credentials modal — tut, post-beta'da magic link'e geç. Backlog'a not. | Modern UX. |
| 11 | **Audit dashboard'da self-elevate denemesi alarm üretsin.** UI tarafında değil ama backend not. | Güvenlik. |
| 12 | **Rol matris view (post-beta).** Y: kullanıcı, X: facility, hücre: role. Heat-tone (admin koyu, viewer açık). | Enterprise feature. |

**Claude Design pilot'una input:**
- 1 sayfa: liste + create modal + bulk action + role matris (post-beta sketch).
- WO pilot'tan miras alınan list-row patterni.

## 13. Bölüm 8 — Manuel & Bilgi Tabanı (1 sayfa)

**Kapsam:** `Manuals.tsx`

### 13.A Mevcut Neryth durumu

- Liste: title, description, category, facility, system, file size, uploadedAt.
- Filter: category + facility + search.
- PDF upload (admin), download (tüm roller), delete (admin).
- **RAG entegre (V6 Phase 7).** Yüklenen manuel PDF'ler embedding'e dönüştürülüp AI chatbot'a kaynak oluşturuyor (`embeddingService` + `pgvector`). Manual'ler chatbot'un güvenilirlik kaynağı.

### 13.B Rakiplerde baskın patern

| Rakip | Liste | Detail | RAG/AI search |
|-------|-------|--------|---------------|
| **MaintainX** | Files tab — asset/WO bağlantılı dosya kütüphanesi. | Inline preview. | Yeni başladı (2025+, AI search beta). |
| **Limble** | Documents library, asset-bazlı. | Inline preview. | Sınırlı. |
| **UpKeep** | Files tab. | Preview. | Yok. |
| **Fiix** | Document management module. | Inline preview + version. | Sınırlı. |
| **eMaint** | Compliance docs ana feature. | Version control. | Yok. |
| **Helm CONNECT** | Document library + form library. | Form-tarzı. | Yok. |
| **SAP / Maximo** | Document linking, version. | Native preview. | Yok. |
| **Yan referans (Notion AI, ChatGPT plugins)** | List + folder. | Side panel. | RAG ana feature. |

**Patern:**
- CMMS pazarında **Manuel + RAG kombinasyonu yeni**. MaintainX 2025'te AI search beta çıkardı, ama Neryth'in V6 Phase 7'de hayata geçen entegrasyonu **doğal rekabet avantajı**.
- Çoğu CMMS "Files" tab'ı asset/WO altında — Neryth'in **Manuel'i ana sayfa olarak çıkarmış olması** RAG'in kaynağı olduğu için doğru.
- **Inline PDF preview** standart — Neryth'te şu an download.

### 13.C Neryth-özel ihtiyaçlar

- **RAG indeksleme görünür.** Yüklenen dosya: "Embedding hazırlanıyor (12 sayfa)", "Hazır", "Hata" durumları. Kullanıcı AI chat'e güvenecekse kaynak hazırlığını görmeli.
- **AI chat'ten manuel'e geri-link.** Chat cevabında "[Manuel: Engine.pdf, sayfa 24]" tıklanır → manuel detay'a + sayfa 24 highlight.
- **Sektör-özel kategori.** Manuel kategorileri (engine, electrical, hydraulic, safety, sektör...) — `useTerminology` ile.
- **Versiyon kontrol.** PDF güncellenirse yeni embedding tetiklenir, eski sürüm arşivde kalır.
- **AI slope yasağı:** "Generated by AI" rozeti yok. RAG cevabı **kaynaklarla güvenilir** ("Manuel: X.pdf, sayfa 24 — alıntı"). Bu yapı zaten Phase 7'de doğru kuruldu.

### 13.D Tavsiyeler

| # | Tavsiye | Sebep |
|---|---------|-------|
| 1 | **Liste + grid toggle.** Grid'de PDF thumbnail (ilk sayfa) + title + facility + status badge (RAG hazır/hazırlanıyor/hata). | Görsel zenginlik. |
| 2 | **RAG status badge.** Cyan "Indekslendi", warn "Hazırlanıyor (~2dk)", crit "Hata — yeniden dene". | Kullanıcı güveni. |
| 3 | **Inline PDF preview drawer.** Tıklayınca sağdan açılan drawer'da PDF (page navigation). | Modern UX. |
| 4 | **AI Chat tetikleyici** kart üst-band. "Bu manuel hakkında soru sor" cyan info CTA. | RAG'i öne çıkar. |
| 5 | **Upload akışı drag-drop.** Dosyayı sürükle/bırak + seçim, multi-file desteği. | UX standartı. |
| 6 | **Versiyon kontrol UI'ı (post-beta).** Detail'de "v1.2 (current), v1.1 (24 Nis), v1.0 (1 Nis)". | Backlog. |
| 7 | **Sektör-özel kategori taxonomy.** `useFacilityFeatures()` ile tesisin sektörüne göre kategori dropdown. | Multi-sector. |
| 8 | **Sayfa-level RAG search bar üstte.** "Manuallerde ara" — `Ctrl+K` global'den ayrı, manuel-domain'i. | Power user. |

**Claude Design pilot'una input:**
- 1 sayfa: liste + grid + upload modal + RAG status visualization + PDF preview drawer + AI chat tetikleyici.

---

## 14. Bölüm 9 — Uyumluluk & Sertifika & Survey (8 sayfa)

**Kapsam:** `Compliance.tsx`, `ComplianceDetail.tsx`, `Certificates.tsx`, `CertificateCreate.tsx`, `CertificateDetail.tsx`, `Surveys.tsx`, `SurveyCreate.tsx`, `SurveyDetail.tsx`

> **Sektör-bağımlı modül seti.** Maritime'da hayati (ISM/SOLAS/MARPOL/MLC), üretim'de farklı framework (ISO 9001/14001/45001), enerji'de NERC CIP, vs. V6 facility feature gating ile sektöre göre aktif/inaktif.

### 14.A Mevcut Neryth durumu

**Compliance / ComplianceDetail:**
- Framework grid: 4 framework hard-coded (ISM, SOLAS, MARPOL, MLC) — **denizcilik leak**, V6 multi-sector ile uyumsuz.
- ⚠️ `FRAMEWORK_COLORS`'da Tailwind default gradient + opacity karışımı (`from-blue-500/20 to-cyan-500/20`) — token sistemi dışı + AI slope sınırında.
- `ComplianceProgressBar` ve `ComplianceBadge` shared component'leri.
- Detail: framework section'ları + check'ler + compliance %.

**Certificates / Create / Detail:**
- Sertifika listesi: name, issuer, issuedDate, expiryDate, document.
- Expiry uyarı: 30/60/90 gün.
- Helm CONNECT'in vessel certificate workflow'una doğrudan rakip.

**Surveys / Create / Detail:**
- Inspection/survey planlama + kayıt.
- Form-driven (custom field yok şu an, post-beta).

### 14.B Rakiplerde baskın patern

| Rakip | Compliance framework | Sertifika tracker | Survey/Inspection |
|-------|----------------------|-------------------|-------------------|
| **MaintainX** | Sınırlı; checklist-based compliance. | Asset-bağlı document expiry. | Inspection rounds. |
| **Limble** | Sınırlı. | Document expiry. | Inspection. |
| **UpKeep** | Sınırlı. | Expiry tracker. | Inspection. |
| **Fiix** | ISO compliance template'leri. | Var. | Var. |
| **eMaint** | **Compliance ana özellik** (FDA, ISO, OSHA, FAA template'leri). Custom audit trail. | Var. | Var. |
| **Helm CONNECT** | **Maritime compliance ana özellik**: ISM, SOLAS, MARPOL, MLC + flag state inspections. **Kart-driven framework selector + section-by-section check.** | **Vessel certificate timeline ana feature** — expiry uyarı, otomatik renewal task. | **Inspection forms — fleet-wide deploy**, automated WO generation from finding. |
| **SAP / Maximo** | Compliance asset register + audit trail. | Native. | Inspection. |

**Patern:**
- **Sektör-spesifik framework tracker** Helm CONNECT (maritime) ve eMaint (FDA/OSHA) en zengin. Neryth'in kart-driven framework grid'i Helm'le aynı dilde — **doğru yön, ama sektör-multi yapılmalı**.
- **Sertifika expiry timeline** modern CMMS'in tamamında. Helm CONNECT'in "next renewal date" + "auto-task generation" akışı en olgun.
- **Inspection → otomatik WO generation** Helm CONNECT + Fiix paterni. Neryth'in surveys → maintenance task akışı bu yönde gelişmeli.

### 14.C Neryth-özel ihtiyaçlar

- **Multi-sector framework set.** Compliance kart-grid'i sektöre göre filtrelensin: maritime (ISM/SOLAS/MARPOL/MLC), manufacturing (ISO 9001/14001/45001), energy (NERC CIP/IEC 61508), aviation (FAA Part 145/ICAO), vs.
- **Sektör-yok-sa sayfa giriş kapısı.** Tesisin sektörü compliance gerektirmiyorsa, sayfa "Bu tesis için uygun değil" empty state'i + diğer sektörlere geçiş.
- **Sertifika sayfası vessel/asset-bağlı.** Helm CONNECT mantığı: certificate timeline + auto-renewal task.
- **Survey wizard custom field (post-beta).** eMaint compliance + Helm inspection forms hybrid.
- **AI slope risk:** Compliance.tsx'teki gradient renk paleti (`from-blue-500/20 to-cyan-500/20 border-blue-500/30` vb.) **token sistemine alınmalı**, sektör ikon-set'i ise sade tek-renk + sektör badge.

### 14.D Tavsiyeler

| # | Tavsiye | Sebep |
|---|---------|-------|
| 1 | **Framework registry data-driven.** Backend'den framework listesi gelir, sektör filter ile UI render. Hard-code ISM/SOLAS/MARPOL/MLC kalksın. | V6 multi-sector. |
| 2 | **`FRAMEWORK_COLORS` gradient palette token'a taşı.** `surface-elev-1` + sektör accent color (cyan/emerald/amber/rose tek bir tonun nüansları). Multi-color rainbow yasak. | Tasarım sistemi + AI slope yasağı. |
| 3 | **Compliance ana sayfa kart-grid kalsın.** Her kart: framework code + version + section count + compliance % bar + son güncelleme. | Helm CONNECT pattern doğru. |
| 4 | **ComplianceDetail section-by-section list + check inline.** Sol: section list (collapsible), sağ: check listesi + status. | Helm pattern. |
| 5 | **Sertifika sayfası vessel-bound timeline view.** X: zaman, Y: sertifika listesi, hücre: aktif/uyarı/expired. Bir bakışta tüm sertifika sağlığı. | Helm CONNECT pattern. |
| 6 | **Sertifika expiry warning level token'lara bağlı:** 90+ gün ok, 30-90 warn, <30 crit. | Pano S11 ile tutarlı. |
| 7 | **Sertifika auto-task gen.** Expiry yaklaşan sertifika için otomatik bir WO + assignee suggestion. | Modern CMMS pattern. |
| 8 | **Survey list + Create wizard 3-step:** template seç → schedule → assign. | UX standartı. |
| 9 | **Survey detail: form + finding'ler + linked WO'lar.** Inspection bulduğu sorun otomatik WO açar (referans). | Helm + Fiix pattern. |
| 10 | **AI slope yok kontrolü:** Sertifika otomasyonu deterministik (expiry tarih + RBAC + assignee suggestion). "AI auto-renew" rozeti yok. | Bölüm 3.2. |
| 11 | **Sektör-yok empty state.** "Bu tesis için uyumluluk modülü aktif değil. Tesisin sektörünü değiştirmek için Ayarlar." | UX clarity. |
| 12 | **8 sayfayı 3 paterne indir:** Compliance shell (list+detail), Certificates shell (list+create+detail), Surveys shell (list+create+detail). Bu 3 patern aynı yapı, sadece içerik farkı. | DRY. |

**Claude Design pilot'una input:**
- 8 sayfa, 3 patern shell'i:
  - **Compliance:** kart-grid + framework detail (section-by-section)
  - **Certificate:** liste + timeline + create + detail
  - **Survey:** liste + 3-step create + detail (form + findings)
- 11 sektör için "framework yok" empty state.
- Pano S11 + WO pilot'tan list-row, badge, detail layout miras.

---

## 15. Bölüm 10 — Raporlar (1 sayfa)

**Kapsam:** `Reports.tsx`

### 15.A Mevcut Neryth durumu

- 3 tab: **Generate** (yeni rapor üret), **Saved** (kaydedilenler), **Scheduled** (zamanlanmış).
- 5 rapor tipi: WORK_ORDER_SUMMARY, MAINTENANCE_COST, INVENTORY_STATUS, SLA_PERFORMANCE, EQUIPMENT_HEALTH.
- Form: rapor tipi + dateFrom + dateTo + facility.
- Output: metrics + table rows + columns + PDF/Excel export.
- `ReportPreviewModal` shared component (Audit S2-S5).

### 15.B Rakiplerde baskın patern

| Rakip | Builder | Saved/Scheduled | Export | Custom |
|-------|---------|-----------------|--------|--------|
| **MaintainX** | **Custom Dashboard builder** + global reports library. KPI kart drag-drop. | Var, scheduled email. | PDF/Excel/CSV. | Çok güçlü. |
| **Limble** | Pre-built + custom. | Var. | PDF/Excel. | Var. |
| **UpKeep** | Pre-built + custom. | Var. | PDF/Excel. | Var. |
| **Fiix** | Custom report builder + dashboards. | Var. | Çok format. | Çok güçlü. |
| **eMaint** | **Compliance reports prominent.** Custom. | Var. | Çok format. | Çok güçlü. |
| **SAP / Maximo** | Çok güçlü ama ENT setup. | Native. | Çok format. | Çok güçlü. |
| **Yan referans (Hex/Mode/Looker)** | Modern dashboard builder. | Native scheduled. | Çok format. | En güçlü. |

**Patern:**
- **Pre-built + Custom dashboard builder** modern CMMS standartı. Neryth şu an **pre-built only** — beta için yeterli, post-beta'da custom builder.
- **Scheduled email reports** çok yaygın — Neryth'in scheduled tab'ı hazır, backend yok henüz.
- **PDF/Excel export** standart — `ReportPreviewModal` zaten var.

### 15.C Neryth-özel ihtiyaçlar

- **Multi-facility raporlama.** Tek facility, çoklu facility seçim, "Tüm tesisler" toggle.
- **Sektör-özel rapor template'leri.** Maritime için "Vessel uptime by class survey", manufacturing için "OEE by line", vb.
- **AI summary (RAG/LLM).** Rapor üretildikten sonra "Bu raporun özeti" cyan info-card. Deterministik özet — "Bu dönemde 24 WO tamamlandı, %12 artış." Sparkle ikon yok, info ikon var.
- **Beta için PDF/Excel yeterli.** Custom dashboard builder post-beta.

### 15.D Tavsiyeler

| # | Tavsiye | Sebep |
|---|---------|-------|
| 1 | **3 tab korunsun.** Generate / Saved / Scheduled. | Bilgi mimarisi doğru. |
| 2 | **Generate sol pane: form, sağ pane: live preview.** Kullanıcı parametre değiştirir, sağda canlı tablo + chart yenilenir. | Modern CMMS pattern. |
| 3 | **5 rapor tipi kart-grid (Generate'in üstünde).** Her kart: ikon + ad + açıklama + "Aç" CTA. Form bunu seçince render. | UX clarity. |
| 4 | **Multi-facility selector.** Default current facility, "+ Diğer tesisler" → multi-select dropdown. | V6 mimari. |
| 5 | **AI summary panel — RAG-driven özet.** Rapor üretildikten sonra "Bu dönemin öne çıkan bulguları" cyan info card, tek paragraf, kaynak metrik referansları. Sparkle yok, info ikonu var. | RAG ürünü olarak farklılaş. |
| 6 | **Saved reports liste-row 64px.** Title + type chip + facility + tarih + format ikonu + actions. | Tutarlılık. |
| 7 | **Scheduled UI'da zamanlama:** günlük/haftalık/aylık + saat + recipients. | Modern. |
| 8 | **Report preview drawer** sağdan açılır, full-screen toggle. | Modern. |
| 9 | **Export butonları (PDF/Excel/CSV) preview üzerinde sticky.** | UX. |
| 10 | **Pano'dan KPI dilini taşı.** Rapor üst-band'inde 4 KPI kartı, ana metrikler. | Tasarım sistemi. |
| 11 | **Custom dashboard builder backlog.** Post-beta. MaintainX paterni. | Roadmap. |

**Claude Design pilot'una input:**
- 1 sayfa, 3 state: Generate (form + live preview), Saved (liste), Scheduled (liste + create modal).
- AI summary card sade, sparkle yok.

## 16. Bölüm 11 — Ayarlar & Hesabım (2 sayfa)

**Kapsam:** `Settings.tsx` (8 tab), `MyAccount.tsx`

### 16.A Mevcut Neryth durumu

**Settings — 8 tab:**
1. **Facility Types** — sektör-bağımsız tesis tipi taxonomy.
2. **Ranks** — denizcilik kıdem hiyerarşisi (Captain/Chief/Engineer…), seed UUID pure format ile (memory: feedback_seed_uuid_no_prefix).
3. **Maintenance Types** — bakım tipi taxonomy (planlı/düzeltici/acil + custom).
4. **Terminology** — `useTerminology` override'ları. Kullanıcı "Vessel" yerine "Ship" görmek isterse.
5. **Language** — 6 aktif dil seçimi (EN/TR/ES/ZH/DE/RU).
6. **Branding** (admin only) — logo, login bg image, app title.
7. **API Integrations** (admin only) — API key yönetimi.
8. **Feedback** (admin only) — kullanıcı geri bildirimleri.

URL search param ile tab persist (`?tab=branding`).

**MyAccount:**
- Kişisel bilgi: name, email, phone (post-beta).
- Şifre değiştir.
- 2FA (post-beta).
- Notification preferences.

### 16.B Rakiplerde baskın patern

| Rakip | Settings layout | Tab sayısı | Kişisel ayar | Branding |
|-------|-----------------|-----------|---------------|----------|
| **MaintainX** | Sol-side nav + sağ content. 6-8 sayfa: Workspace, Members, Categories, Locations, Custom Fields, Integrations, Billing. | 6-8 | "Profile" ayrı sayfa. | Workspace branding (logo). |
| **Limble** | Tab'lı + sub-tab. | 6-7 | Account/Profile ayrı. | Sınırlı. |
| **UpKeep** | Settings overview kartlar + tıkla detail. | 8-10 | Ayrı. | Var. |
| **Fiix** | Sol-side nav + ENT setting. | 10+ | Ayrı. | Var. |
| **eMaint** | Custom field-heavy ayar. | 10+ | Ayrı. | Var. |
| **Linear** (yan ref) | Sol-side nav, hızlı arama, kompakt. | 8 | Ayrı. | Sınırlı. |
| **Notion** (yan ref) | Sol-side nav, modal-style. | 6-8 | Ayrı. | Workspace. |

**Patern:**
- **Sol-side nav + sağ content** modern enterprise SaaS standartı (Linear/Notion/MaintainX). Üst-tab dile takılır 8 tab'da.
- **Profile/Account ayrı sayfa** standart.
- **URL persistence** (Linear, Notion) — Neryth'te zaten var.

### 16.C Neryth-özel ihtiyaçlar

- **8 tab üst-row'da darmadağın.** Settings'in tab sayısı arttıkça (post-beta: subscription, API webhooks, audit log eklenebilir) yatay scroll olur. **Sol-side nav layout'una geçiş şart.**
- **Multi-tenant tenant settings ↔ user settings ayrımı.** Tenant-level (branding, integrations, taxonomies) ile user-level (language, terminology override, notifications) net ayrılsın.
- **`useTerminology` UI'ı.** Kullanıcı sektör terminolojisini canlı override eder — preview gerek.
- **Branding white-label.** Logo + login bg + app title — tenant satışında value prop.
- **Sektör-default seed taxonomy.** İlk facility create'inde sektörün default Facility Types + Ranks + Maintenance Types yüklenir; kullanıcı override edebilir.

### 16.D Tavsiyeler

| # | Tavsiye | Sebep |
|---|---------|-------|
| 1 | **Üst-tab → sol-side nav.** 8+ tab artık üst row'a sığmıyor. Linear/Notion patterni sol nav (icon + label, daraltılabilir). | UX scale. |
| 2 | **Settings ana sayfa "overview" kart-grid (post-beta).** Tıkla → ilgili tab. Kullanıcı en çok ne yapılır görsün. | UX clarity. |
| 3 | **Tenant settings vs user settings ayrımı görsel.** Sol nav'da iki section header: "Workspace" (admin only) ve "Personal". | Bilgi hiyerarşisi. |
| 4 | **Terminology preview kart.** Kullanıcı override yazınca anında "Sayfa örneği: Bakım Emirleri vs İş Emirleri" görsün. | UX. |
| 5 | **Branding live preview.** Logo yükleyince anında login mock ekran preview. | White-label satış. |
| 6 | **MyAccount ayrı sayfa olarak korunsun.** Settings'in user tab'ı olmasın. | Bilgi mimarisi. |
| 7 | **Notification preferences kategorize.** WO atandı / overdue / approval bekliyor / mention — her birine email/in-app/push toggle. | Kontrol. |
| 8 | **2FA setup wizard (post-beta).** TOTP QR + recovery code. | Güvenlik. |
| 9 | **Component dili tek.** BrandingSettings, ApiIntegrationsSettings, vs. token-driven custom CSS. | DRY. |
| 10 | **Audit log ayar tab'ı (post-beta).** Workspace seviyesinde "kim, ne, ne zaman" log. | Compliance. |
| 11 | **API integrations sayfası: Linear-tarzı list + detail drawer.** Key generate, webhook URL, last used timestamp. | Modern. |
| 12 | **Sektör default seed UI'da görünür.** "Bu tesisin sektörü Üretim — varsayılan rank/type'lar yüklendi. Override için aşağıdan." | Beklenti yönetimi. |

**Claude Design pilot'una input:**
- 2 sayfa, ana state'ler:
  - **Settings:** sol-side nav + sağ content (her tab için bir state). Light + dark.
  - **MyAccount:** profil + şifre + 2FA + notifications kart-bazlı.
- Linear/Notion bilgi mimarisi referans, custom token görsel dil.

---

## 17. Bölüm 12 — Pricing & 404 (2 sayfa)

**Kapsam:** `Pricing.tsx` (beta lock — Coming Soon), `NotFound.tsx`

### 17.A Mevcut Neryth durumu

**Pricing:**
- 3 plan: Basic (₺990/ay), **Pro (₺2.490/ay) — popular highlight**, Enterprise (custom).
- Feature listesi: included/excluded checkmark.
- TR Lira fiyatlama (locale-aware post-beta'da multi-currency).
- **Beta lock aktif** (memory: project_neryth_beta_lock_deploy): "Coming Soon" maskesi, gerçek "Subscribe" CTA'sı pasif. CTA: "Daveti talep et" → mailto.

**NotFound:**
- Standart 404 sayfası — Neryth logo + "Sayfa bulunamadı" + Pano'ya dön CTA.

### 17.B Rakiplerde baskın patern

| Rakip | Pricing yapı | Plan sayısı | Currency | 404 |
|-------|-------------|-------------|----------|-----|
| **MaintainX** | Free + Essential + Premium + Enterprise. 4 plan, kart-grid. | 4 | USD only public, multi-currency sales. | Standard. |
| **Limble** | Standard + Premium + Premium+. 3 plan + custom enterprise. | 3+ | USD. | Standard. |
| **UpKeep** | Lite + Starter + Professional + Business+. 4 plan. | 4 | USD. | Standard. |
| **Fiix** | Free + Basic + Professional + Enterprise. 4 plan. | 4 | USD. | Standard. |
| **eMaint** | 3 tier sales-driven. | 3 | USD. | Standard. |
| **Stripe** (yan ref) | Tek pricing tablosu, yatay sticky comparison. | 3-4 | Locale-aware. | Olağanüstü creative 404. |
| **Vercel** (yan ref) | Hobby (free) + Pro + Enterprise. 3 plan kart. | 3 | USD. | Quirky 404 + ASCII art. |

**Patern:**
- **3-4 plan kart-grid** standart. Neryth'in 3 planı doğru zone'da.
- **"Popular" highlight** standart — Neryth'te var (Pro plan).
- **Free tier** SaaS'ta yaygın, Neryth'te yok. Beta sonrası tartışılır.
- **Multi-currency** locale ile auto-detect (Stripe pattern), Neryth'te post-beta.

### 17.C Neryth-özel ihtiyaçlar

- **Beta lock korunsun.** "Coming Soon" maskesi, "Talep et" CTA'sı aktif. Pricing tablosu görünür ama disabled CTA'lar.
- **TR Lira default + EN'de USD/EUR.** Locale-aware fiyatlama post-beta.
- **Multi-facility plan limit.** Plan başına maks tesis ve user (zaten var: Basic 5/10, Pro 10/30).
- **404 sektör-yok varlığa düşerse net açıklama.** Örn. tesis silinmiş ama URL bookmark.

### 17.D Tavsiyeler

| # | Tavsiye | Sebep |
|---|---------|-------|
| 1 | **Pricing kart-grid 3 plan korunsun.** Pro highlight ortada, ring border (cyan token). | UX standartı. |
| 2 | **"Coming Soon" maskesi sade.** Üstte "Beta sürecindeyiz, satın alma yakında" cyan info banner + "Daveti talep et" CTA. Tablo görünür ama subscribe butonları disabled + tooltip. | Beta lock korunması. |
| 3 | **Feature satırı checkmark renk tokenı:** included `n-ok`, excluded `n-text-sub`. Plan farkları görsel. | Tasarım sistemi. |
| 4 | **"Karşılaştır" toggle (post-beta).** Plan kartları yatay scroll → tek-tablo karşılaştırma view. | Modern pattern. |
| 5 | **Annual/Monthly toggle (post-beta).** Yıllık %20 indirim (sales motivasyonu). | Modern. |
| 6 | **404 sayfası:** Neryth logosu + "Sayfa bulunamadı" + "Pano'ya dön" CTA + ufak ascii art veya minimalist illustration (sektör-nötr). Aşırı creative gitme — endüstriyel ton. | Tone tutarlılığı. |
| 7 | **404 → kontekstual link.** Eğer URL'de facility ID varsa "Tesisleriniz" linki, WO ID varsa "Bakım Emirleri", vs. | UX bonus. |
| 8 | **TR Lira default — `formatCurrency(amount, locale)` helper.** Post-beta multi-currency. | i18n. |
| 9 | **AI slope yok kontrolü:** Pricing'de "AI features" rozeti olabilir ama "✨ AI-powered" yerine "RAG-tabanlı manuel asistanı" gibi açıklayıcı. | Bölüm 3.2. |

**Claude Design pilot'una input:**
- 2 sayfa: Pricing (beta lock + tablo) + 404.
- Pricing: 3 plan kart, Pro highlight cyan ring. Beta banner üstte.
- 404: minimal, sektör-nötr.

## 18. Final Sentez — Pilot Sırası & Tasarım Sistemi Etkisi

### 18.1 Pilot Sırası — 5 dalga, bağımlılık-aware

> **Disiplinli pilot pattern (3 May dersi):** her sayfa Claude Design'da iterasyon → Kaan onayı → React'e port → smoke → bir sonraki. Hiçbir sayfa "toplu" deploy edilmez. Önceki sayfa onaylanmadan sonrakine geçilmez.

#### Dalga 1 — Pilot çekirdeği (kalıt yaratan)

| Sıra | Sayfa | Sebep | Çıktı (component'ler shared library'e) |
|------|-------|-------|----------------------------------------|
| **1.1** | **WorkOrders** (list + kanban) | CMMS'in kalbi; en zengin patern havuzu (filter, view toggle, bulk action, create modal, list-row, kanban-card). Onaylandığında 14 sayfaya kalıt. | `ListRow`, `KanbanCard`, `KanbanColumn`, `FilterChipBar`, `BulkActionBar` (zaten var, refine), `CreateModal` shell, `StatusBadge`, `PriorityBadge`, `TypeBadge`, `ViewToggle` |
| **1.2** | **WorkOrderDetail** | 2-col desktop / scroll mobile shell, sağ rail thread, inline checklist, photo grid. Detail sayfalarına kalıt. | `DetailHeader`, `RightRailThread`, `ActivityFeedItem`, `CommentItem`, `InlineChecklist`, `PhotoGrid`, `StatusTransition` |
| **1.3** | **Pano (Dashboard) ufak refine** | S11 zaten onaylı; pilot 1.1+1.2 sırasında bulunan token rafineleri Pano'ya geri yansır. | `KPICard` (rafine), `WidgetCard`, `RightPanelLayout` |

**Dalga 1 onaylandıktan sonra:** Token sistemi + 14+ shared component dondurulur. Bu **temel referans seti**. Sonraki dalgalar bu seti kullanır, yenisini ekler ama yapısını değiştirmez.

#### Dalga 2 — V6 omurgası (facility-level USP'yi gösteren)

| Sıra | Sayfa | Sebep | Yeni component'ler |
|------|-------|-------|--------------------|
| **2.1** | **Facilities** (list + grid toggle) | V6 mimarisi merkezi. Sektör chip-bar + multi-sector list. | `SectorBadge` (zaten var, refine), `SectorChipFilter`, `FacilityCard`, `GridListToggle` |
| **2.2** | **FacilityDetail** | Tab'lı, sektör-aware feature gating görünür. | `TabBar` (sektör-gated), `SectorPresetPreview` (var, refine), `FacilityHeader`, `RightRailAudit` |
| **2.3** | **FleetDashboard** | Multi-sector comparison + Helm CONNECT vessel board ilhamı. | `HealthScoreCard`, `AlertListItem`, `ComparisonChart`, `SectorGroupBy` |
| **2.4** | **MyFacilities** | Kullanıcının kendi tesis listesi, facility switcher Pano ile entegre. | `FacilityMiniCard`, `FacilitySwitcher` (sidebar/header) |

#### Dalga 3 — CRUD sayfaları (kullanım yoğunluğu yüksek)

| Sıra | Sayfa | Sebep | Yeni |
|------|-------|-------|------|
| **3.1** | **Inventory** | Saha kullanımı yoğun, QR scan mobile primary. | `StockLevelBar` (var, refine), `QRScanButton` (var, refine), `LowStockBanner`, `MovementModal` |
| **3.2** | **Personnel** | RBAC görsel + multi-facility assign. | `RoleChip`, `RankChip`, `FacilityChipList`, `CredentialsModal` (var) |
| **3.3** | **Suppliers** | Standart CRUD, PO ile bağlantı. | `SupplierMiniCard` |
| **3.4** | **PurchaseOrders + Create + Detail** | PO timeline + receive flow. | `StatusTimeline`, `LineItemTable`, `ReceiveModal`, `POPDFPreview` (post-beta) |
| **3.5** | **Maintenance** | Approval workflow PENDING/APPROVED/REJECTED. | `ApprovalRow`, `PhotoUploader` (var), `RunningHoursModal` |
| **3.6** | **Checklists** | MaintainX procedure builder UX. | `ChecklistTemplateBuilder`, `StepTypeSelector`, `StepPreview` |
| **3.7** | **SLAs** | Matrix view (priority × type). | `SLAMatrix`, `SLAEditModal` |

#### Dalga 4 — Sektör-bağımlı modüller

| Sıra | Sayfa | Sebep | Yeni |
|------|-------|-------|------|
| **4.1** | **Compliance + Detail** | Multi-sector framework + Helm CONNECT pattern. | `FrameworkCard`, `ComplianceProgressBar` (var, refine), `SectionList`, `CheckRow` |
| **4.2** | **Certificates + Create + Detail** | Helm vessel certificate timeline. | `CertificateTimeline`, `CertificateCard`, `ExpiryBadge` |
| **4.3** | **Surveys + Create + Detail** | Inspection forms + WO generation. | `SurveyWizard`, `FindingItem`, `LinkedWOList` |
| **4.4** | **Manuals** | RAG-bağlantılı, AI chat tetikleyici. | `RAGStatusBadge`, `PDFPreviewDrawer`, `AIChatTrigger` |
| **4.5** | **Reports** | 3-tab (Generate/Saved/Scheduled) + AI summary. | `ReportTypeCard`, `LivePreviewPane`, `AISummaryCard`, `ReportPreviewModal` (var, refine) |

#### Dalga 5 — Auth + Onboarding + Settings + Pricing + 404

| Sıra | Sayfa | Sebep | Yeni |
|------|-------|-------|------|
| **5.1** | **Login + Forgot + Reset + EmailVerify** | Tek shell, 5 state. | `AuthCardShell`, `AuthStatusCard` |
| **5.2** | **Register (beta lock)** | Amber → cyan rengini hizala. | reuse `AuthCardShell` |
| **5.3** | **Onboarding + FacilitySetup** | Wizard component, kategorize SectorPicker. | `WizardShell`, `StepIndicator`, `SectorPicker` (var, kategorize refine), `SectorPresetPreview` (var, refine) |
| **5.4** | **Settings** | Sol-side nav 8+ tab. | `SettingsSideNav`, `SettingsTabContent`, `BrandingSettings` (var), `ApiIntegrationsSettings` (var) |
| **5.5** | **MyAccount** | Kişisel profil. | `ProfileCard`, `PasswordChangeForm`, `NotificationPrefs` |
| **5.6** | **Pricing (beta lock) + NotFound** | Statik. | `PlanCard`, `BetaLockBanner`, `EmptyState404` |

### 18.2 Tasarım Sistemi Etkileri — Token + Component katmanları

#### 18.2.1 Token katmanı (S11'den geliyor, korunur)

```
Color tokens:
  --n-text, --n-text-sub, --n-muted
  --n-accent (cyan-500), --n-accent-soft, --n-accent-hover
  --n-ok, --n-warn, --n-crit, --n-info
  --n-panel, --n-panel-alt, --n-panel-elev
  --n-border, --n-border-strong

Surface tokens:
  --surface-elev-0 (page bg)
  --surface-elev-1 (card)
  --surface-elev-2 (modal/drawer)
  --surface-tint-cyan (KPI card glass)

Spacing: 4px grid (4/8/12/16/20/24/32/40/48/64)
Radius: 4/8/12/16
Shadow: --shadow-flat, --shadow-card, --shadow-cyan-glow (KPI), --shadow-elev (modal)
Motion: --motion-fast (120ms ease-out), --motion-base (200ms cubic-bezier), --motion-slow (320ms)
```

#### 18.2.2 Component katmanları

**L0 — Atomlar (15-20 component):** Button, Input, Select, Checkbox, Radio, Toggle, Badge, Chip, Avatar, Icon, Spinner, Skeleton, Divider, Tooltip, Tag.

**L1 — Compound (25-30 component):** ListRow, KanbanCard, KanbanColumn, KPICard, WidgetCard, FilterChipBar, BulkActionBar, ViewToggle, StatusBadge, PriorityBadge, RoleChip, RankChip, SectorBadge, SectorChipFilter, FacilityCard, FacilityMiniCard, HealthScoreCard, StockLevelBar, ExpiryBadge, RAGStatusBadge, EmptyState, EmptyState404, BetaLockBanner, LowStockBanner, ConfirmDialog, Modal shell, Drawer shell, Toast.

**L2 — Composite (15-20 component):** DetailHeader, RightRailThread, ActivityFeedItem, CommentItem, InlineChecklist, PhotoGrid, StatusTransition, StatusTimeline, LineItemTable, ApprovalRow, ChecklistTemplateBuilder, SLAMatrix, FrameworkCard, CertificateTimeline, SurveyWizard, AISummaryCard, ReportTypeCard, AuthCardShell, AuthStatusCard, WizardShell, StepIndicator.

**L3 — Layout (5-7 component):** AppShell (sidebar + header), SettingsSideNav, RightPanelLayout, TabBar, BottomTabBar (mobile), GridListToggle.

**Toplam:** ~60-75 shared component. Pilot Dalga 1'de yaklaşık 14, Dalga sonunda 60+. Bu component'ler `frontend/src/components/shared/` altına çıkar (Audit S2-S5'te zaten 16 yeni shared component eklendi, bunları extend edeceğiz).

### 18.3 "AI Slope" Final Kontrol Listesi

Her sayfa Claude Design pilot'undan onay almadan önce bu kontrol listesi geçilir:

| # | Kontrol | Geçer | Düşer |
|---|---------|-------|-------|
| 1 | **Renk paleti** sadece token'lar mı kullanıyor? Default Tailwind utility (`bg-purple-500` vs.) yok mu? | ✅ | ❌ |
| 2 | **Mor/pembe gradyan** var mı? | Yok ✅ | Var ❌ |
| 3 | **Sparkle ✨ / lightning ⚡ ikonları** AI vaadi imâ ediyor mu? | Yok ✅ | Var ❌ |
| 4 | **Glassmorphism** sadece amaçlı mı (KPI kart, elevated modal)? Her yerde aşırı blur yok mu? | Amaçlı ✅ | Aşırı ❌ |
| 5 | **Abstract floating particle / dot arka plan** var mı? | Yok ✅ | Var ❌ |
| 6 | **"AI-Powered" / "Generated by AI" rozeti** kullanım dilini bozar mı? | RAG için "Manuel kaynaklı" çerçevesi var ✅ | Magic vaadi var ❌ |
| 7 | **Bouncing/spring animation** endüstriyel toneu bozuyor mu? | 120-200ms ease-out ✅ | Spring/bouncy ❌ |
| 8 | **Generic Vercel/Supabase template skeleton** mı yoksa Pano S11 dilinin devamı mı? | Devam ✅ | Generic ❌ |
| 9 | **Emoji-heavy CTA** profesyonel toneu bozuyor mu? | Sade label ✅ | Emoji ❌ |
| 10 | **Sektör-nötrlük**: tek sektörün dili (denizcilik veya üretim) baskın mı? | `useTerminology` ile dinamik ✅ | Hard-code ❌ |
| 11 | **i18n**: hardcoded string yok mu? Tüm label `t('...')` mı? | Tam i18n ✅ | Hard-code ❌ |
| 12 | **RTL hazırlığı**: layout `margin-inline` kullanıyor mu? | Hazır ✅ | LTR-only ❌ |
| 13 | **Light + dark eşit kalitede** mi? | Eşit ✅ | Yarı ❌ |
| 14 | **Erişilebilirlik**: kontrast WCAG AA, focus ring var, keyboard navigation çalışıyor? | OK ✅ | Eksik ❌ |
| 15 | **Mobile parity**: 56px touch target, drawer alt'a kayar, list satırı okunaklı? | OK ✅ | Eksik ❌ |

**14/15 sayfanın bu kontrolden geçmesi şart.** 1-2 küçük sapmaya tolerans var ama #1, #2, #3, #6, #10, #11 **zero tolerance**.

### 18.4 Çıkış Sonrası Aksiyon Planı

| # | Aksiyon | Sahip | Tahmini süre |
|---|---------|-------|--------------|
| 1 | **Bu raporun gözden geçirilmesi + Kaan onayı.** Eksik bulgular eklenir. | Kaan + Claude | 30 dk |
| 2 | **Dalga 1.1 — WorkOrders Claude Design pilot.** Vanilla JS + custom CSS, list view + kanban view + create modal + filter bar. | Claude (Chrome MCP via neryth-app) | 90-120 dk |
| 3 | **Dalga 1.1 onay → React port** (frontend/src/pages/WorkOrders.tsx + shared components). | Claude (sandbox) | 90 dk |
| 4 | **Smoke test (Chrome browser)** — light/dark, hover, modal, drawer, mobile responsive. | Claude (Chrome MCP) | 30 dk |
| 5 | **Dalga 1.2 — WorkOrderDetail.** Aynı akış. | Claude | 90-120 dk |
| 6 | **Dalga 1.3 — Pano refine.** S11 + token rafineleri. | Claude | 60 dk |
| 7 | **Dalga 1 onay sonrası token + 14 component dondurma.** Tasarım sistemi v1.0 baseline. | Kaan + Claude | 30 dk |
| 8 | **Dalga 2-5 sırası, sayfa sayfa pilot → onay → port → smoke.** | Claude | ~30-40 saat toplam (40 sayfa) |
| 9 | **Final cross-page tutarlılık denetimi.** Tüm sayfaları tek session'da Chrome MCP ile gez, AI slope kontrol listesi ile her sayfa puanla. | Claude | 4 saat |
| 10 | **Production deploy + beta-açılır status'a geçiş.** | Kaan | 2 saat |

**Toplam tahmini süre:** 40-50 saat çalışma — ama disiplinli pilot pattern ile parça-parça, her parçada Kaan onayı.

### 18.5 Riskler & Azaltıcılar

| Risk | Azaltıcı |
|------|----------|
| Claude Design context limit (S11'de yaşandı) | Her sayfa kendi pilot session'unda; sayfa onaylandıktan sonra sandbox'a port + memory'e kaydet (`project_neryth_pilot_X.md`). |
| AI slope sapması | Her pilot sonrası §18.3 checklist mecburi geçilir. 1 sapma → düzelt, sonra port. |
| Token sistemi bozulması | Dalga 1 sonrası dondurulan token + component baseline'a karşı her yeni sayfa karşılaştırılır. Yeni token eklenirse rationale (markdown comment). |
| Tutarsız dil (çokça lisan + sektör) | Her pilot için sayfa 6 dil + 3 sektör (Maritime/Manufacturing/Energy) kombine senaryosunda gözden geçirilir. |
| Mobile parity ihmal | Her pilot için desktop + mobile (320px / 768px / 1280px) snapshot. |
| Beta lock'un yanlışlıkla kalkması | Pricing + Register sayfalarında `BetaLockBanner` zorunlu, pilot'ta kart sketches yapılır ama `disabled` state korunur. |
| 3 May'daki hızlı revert tekrarı | Her pilot tek sayfa, smoke geçmeden sonrakine yok. Memory'e durum kaydet. |

### 18.6 Bu Raporu Nasıl Kullanmalı

1. **Önce oku** (15-20 dk).
2. Eksik gördüğün bulguları yorum olarak işaretle. Ben rapora ekleyebilirim.
3. **Pilot Dalga 1.1'e (WorkOrders) onay ver** → Claude Design `neryth-app` projesinde başlatırım.
4. Her dalga sonrası sayfa-sayfa onay/red ver. Disiplinli pilot pattern (3 May dersi).

---

**Rapor durumu:** Tamamlandı. 14 sayfa ailesi karşılaştırıldı, 60+ tavsiye verildi, pilot sırası çıkarıldı, tasarım sistemi etkileri haritalandı, AI slope kontrol listesi hazırlandı.

**Sonraki adım:** Kaan onayı → Dalga 1.1 (WorkOrders) Claude Design pilot başlatma.

---

## Kaynaklar

- [MaintainX Help Center — View and Filter Work Orders](https://help.getmaintainx.com/view-and-filter-work-orders)
- [MaintainX — Work Order Management Use Cases](https://www.getmaintainx.com/use-cases/work-order-management)
- [MaintainX — Mobile App Overview](https://help.getmaintainx.com/getting-started-new-users/mobile-app-overview)
- [MaintainX — How to Build a Work Order Dashboard](https://www.getmaintainx.com/blog/how-to-build-a-work-order-dashboard)
- [Limble — Mobile CMMS App](https://limble.com/products/mobile-app)
- [Limble — UpKeep vs Fiix Comparison](https://limble.com/learn/upkeep-vs-fiix)
- [Capterra — MaintainX Software 2026](https://www.capterra.com/p/179296/GetMaintainx/)
- [Capterra — Limble Software 2026](https://www.capterra.com/p/162600/Limble-CMMS/)
- [SelectHub — UpKeep vs Fiix 2025](https://www.selecthub.com/cmms-software/upkeep-vs-fiix/)
- [Helm CONNECT — Maritime Fleet Management Platform](https://www.helmoperations.com/)
- [Helm CONNECT — Compliance](https://www.helmoperations.com/compliance)
- [Helm CONNECT — Maintenance](https://www.helmoperations.com/maintenance)
- [Coast — eMaint Alternatives 2025](https://coastapp.com/blog/emaint-alternatives/)
- [Makula — eMaint vs UpKeep](https://www.makula.io/blog/emaint-vs-upkeep-a-comprehensive-comparison-for-smart-cmms-choices)
- [Accruent — Best CMMS Software 2026](https://www.accruent.com/resources/knowledge-hub/best-cmms-software-comparison)
- [Snapfix — Best Work Order Management Software 2026](https://snapfix.com/news/best-work-order-management-softwares)
- [Zoidii — Work Order Kanban View Overview](https://zoidii.com/helppost/cmms-workorder-kanban)
- Neryth `frontend/src/pages/` kaynak kodu (40 sayfa) — yerel inceleme
- Memory dosyaları (`MEMORY.md` + 30+ memory entry) — proje hafızası, S11 Pano onayı, Audit raporları, sprint sonuçları
