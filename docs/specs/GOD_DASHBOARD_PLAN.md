# Neryth God Dashboard — Kapsamlı Plan Dokümanı

> **Tarih:** 6 Nisan 2026
> **Hazırlayan:** Claude (A1 — Sistem Analisti rolüyle)
> **Hedef:** Kaan ve arkadaşı için tüm sistemi yöneten, izleyen ve analiz eden ayrı bir admin paneli

---

## 1. Vizyon ve Amaç

God Dashboard, Neryth platformunun **yaratıcıları** (Kaan + ortak) için tasarlanmış, multi-tenant SaaS sisteminin tamamını kuşbakışı gören ve yöneten bir komuta merkezidir. Normal tenant dashboard'larından tamamen ayrı bir uygulamadır.

**Temel Misyon:**
- Tüm şirketleri (tenant'ları) oluştur, yönet, askıya al
- Her şirketin yönetici admin'ini ata ve izle
- Personel kayıtlarını, aktivitelerini ve aktif saat aralıklarını takip et
- Feedback/şikayetleri incele ve yanıtla
- Error log'ları gerçek zamanlı izle
- Gerçek sistem verilerini (uptime, API performansı, DB sağlığı) gör
- Platform genelinde gelir, büyüme ve churn analizi yap

---

## 2. Mevcut Backend Altyapı Analizi

### Zaten Mevcut Olan (Backend'de hazır)

| Bileşen | Durum | Endpoint / Model |
|---------|-------|------------------|
| **PLATFORM_ADMIN rolü** | Mevcut | `AdminRole.PLATFORM_ADMIN` (Prisma enum) |
| **AdminUser modeli** | Mevcut | `email`, `passwordHash`, `name`, `role` |
| **Impersonation (Shadow Mode)** | Mevcut | `POST /api/admin/tenants/:id/impersonate` — şifre doğrulamalı, 15dk token, GodAuditLog'a yazıyor |
| **GodAuditLog** | Mevcut | IMPERSONATE, VIEW_COMPANY, VIEW_ERRORS, VIEW_USER_SESSION vb. action'lar |
| **ErrorTrackingLog** | Mevcut | type, severity, stackTrace, endpoint, method, statusCode, companyId, userId |
| **Tenant CRUD** | Mevcut | GET/POST/PATCH tenants, suspend, domain yönetimi |
| **Analytics endpoint'leri** | Mevcut | overview, users, works, feedback, activity-logs, company-users |
| **God Dashboard endpoint'leri** | Mevcut | `/api/admin/god/dashboard`, `/god/errors`, `/god/company/:id/activity`, `/god/sessions` |
| **Feedback sistemi** | Mevcut | BUG, FEATURE_REQUEST, IMPROVEMENT, OTHER tipleri — status lifecycle var |
| **Session tracking** | Mevcut | RefreshToken modeli: ipAddress, userAgent, deviceSession |
| **Rate limiting** | Mevcut | God: 30/15dk, Analytics: 60/15dk, Impersonation: 5/15dk |

### Eksik Olan / Eklenmesi Gereken

| Bileşen | Durum | Açıklama |
|---------|-------|----------|
| **Frontend uygulaması** | YOK | God Dashboard frontend'i hiç yok |
| **Kullanıcı aktivite saatleri endpoint'i** | YOK | Personelin aktif olduğu saat aralıklarını döndüren endpoint |
| **Sistem sağlığı endpoint'i** | YOK | CPU, memory, DB bağlantı havuzu, uptime metrikleri |
| **Real-time WebSocket** | YOK | Canlı veri akışı için WebSocket altyapısı |
| **Engagement scoring** | YOK | Kullanıcı/şirket sağlık skoru hesaplama |
| **Gelir/fatura analizi** | YOK | MRR, ARR, churn metrikleri (billing sistemi yoksa mock data) |
| **Toplu bildirim gönderme** | YOK | Tüm tenant admin'lerine duyuru gönderme |
| **Export/rapor motoru** | YOK | CSV/PDF export, zamanlanmış raporlar |

---

## 3. Teknik Mimari

### 3.1 Deployment Stratejisi

```
god-dashboard/                    # Ayrı React uygulaması
├── src/
│   ├── api/                      # API client (Axios/Fetch)
│   ├── components/               # Shared UI components
│   ├── layouts/                  # Dashboard layout, sidebar
│   ├── pages/                    # Sayfa bazlı route'lar
│   ├── stores/                   # Zustand state management
│   ├── hooks/                    # Custom React hooks
│   ├── utils/                    # Helpers, formatters
│   └── styles/                   # Global styles, design tokens
├── public/
├── index.html
├── vite.config.ts
├── tailwind.config.ts
├── tsconfig.json
└── package.json
```

**Stack:**
- **Framework:** React 18 + TypeScript + Vite
- **Styling:** Tailwind CSS (özel God tema paleti)
- **State:** Zustand (mevcut Neryth ile tutarlı)
- **Data Fetching:** TanStack Query (React Query)
- **Charts:** Recharts (veya Apache ECharts — daha güçlü heatmap desteği)
- **Tablolar:** TanStack Table (sıralama, filtreleme, pagination)
- **İkonlar:** Lucide React
- **Tarih:** date-fns
- **WebSocket:** Socket.io-client (real-time için)
- **Port:** 5174 (mevcut frontend 5173'te)

### 3.2 Backend Ek Endpoint'ler (Yeni)

```
# Kullanıcı Aktivite Saatleri
GET /api/admin/god/users/activity-hours
  → Saat bazlı login/aksiyon dağılımı (0-23 arası heatmap data)

# Sistem Sağlığı
GET /api/admin/god/system-health
  → process.memoryUsage(), os.cpuUsage(), DB pool stats, uptime

# Engagement Skoru
GET /api/admin/god/companies/:id/health-score
  → Aktif kullanıcı oranı, login sıklığı, feature kullanımı, hata oranı

# Toplu Bildirim
POST /api/admin/god/announcements
  → Tüm tenant admin'lerine bildirim gönder

# Export
GET /api/admin/god/export/:type
  → companies, users, errors, feedback → CSV/JSON

# WebSocket Events (Socket.io)
god:error-stream       → Gerçek zamanlı hata akışı
god:session-stream     → Aktif oturum değişiklikleri
god:activity-stream    → Platform geneli aktivite feed
```

### 3.3 Auth Akışı

```
God Login
  │
  ▼
POST /api/admin/auth/login
  → AdminUser tablosundan doğrula
  → role === PLATFORM_ADMIN kontrolü
  → JWT token (type: 'admin') döndür
  │
  ▼
Frontend: Token'ı localStorage'a kaydet
  → Her request'e Authorization: Bearer <token> ekle
  → authenticateAdmin + requirePlatformAdmin middleware'leri doğrular
```

---

## 4. Tema: "Obsidian Command" (God Panel Özel Teması)

Template'teki Nautical Forge yeşil temasından farklı olarak, God Dashboard için **koyu lacivert + kırmızı/turuncu aksan** temalı bir "üst güç" hissi veren paleti öneriyorum.

### 4.1 Renk Paleti

```css
:root {
  /* === OBSIDIAN COMMAND — GOD DASHBOARD THEME === */

  /* Arka Plan Katmanları */
  --god-bg-floor:        #0B0E14;    /* En derin katman — koyu lacivert/siyah */
  --god-bg-surface:      #111620;    /* Sidebar, ana yüzeyler */
  --god-bg-card:         #1A1F2E;    /* Kartlar, paneller */
  --god-bg-elevated:     #232A3B;    /* Hover, elevated elementler */
  --god-bg-input:        #2A3247;    /* Input alanları */

  /* Aksan Renkleri */
  --god-accent-primary:  #E63946;    /* Kırmızı — ana CTA, kritik uyarılar */
  --god-accent-hot:      #FF6B35;    /* Turuncu — sıcak metrikler, trendler */
  --god-accent-gold:     #F5C842;    /* Altın — başarı, premium göstergeler */
  --god-accent-cyan:     #00D4FF;    /* Cyan — bilgi, linkler, grafikler */
  --god-accent-green:    #10B981;    /* Yeşil — sağlıklı, aktif durumlar */

  /* Metin */
  --god-text-primary:    #F0F2F5;    /* Birincil metin — neredeyse beyaz */
  --god-text-secondary:  #8B95A8;    /* İkincil metin — gri-mavi */
  --god-text-muted:      #4A5568;    /* Soluk metin — placeholder, disabled */

  /* Gradient */
  --god-gradient-cta:    linear-gradient(135deg, #E63946, #FF6B35);
  --god-gradient-card:   linear-gradient(180deg, rgba(26,31,46,0.9), rgba(17,22,32,0.95));
  --god-gradient-glass:  linear-gradient(135deg, rgba(35,42,59,0.6), rgba(26,31,46,0.4));

  /* Glassmorphism */
  --god-glass-bg:        rgba(26, 31, 46, 0.7);
  --god-glass-blur:      blur(16px);
  --god-glass-border:    1px solid rgba(240, 242, 245, 0.06);

  /* Gölgeler */
  --god-shadow-sm:       0 2px 8px rgba(0, 0, 0, 0.3);
  --god-shadow-md:       0 8px 24px rgba(0, 0, 0, 0.4);
  --god-shadow-glow:     0 0 20px rgba(230, 57, 70, 0.15);

  /* Border */
  --god-border-subtle:   rgba(240, 242, 245, 0.06);
  --god-border-active:   rgba(230, 57, 70, 0.3);
}
```

### 4.2 Tema Karakteri

- **Koyu lacivert/siyah** zemin → "gece komuta merkezi" hissi
- **Kırmızı gradient CTA** → güç ve otorite
- **Cyan bilgi rengi** → data ve teknoloji
- **Altın aksan** → premium, başarı göstergeleri
- **Glassmorphism kartlar** → template'teki blur efektini korur ama koyu palette
- **Border yok kuralı** template'ten devam eder — yüzey renk farkıyla ayrım

---

## 5. Sayfa Yapısı ve Detaylı Feature Planı

### Sidebar Navigasyonu

```
🔱 NERYTH GOD
───────────────────
📊  Dashboard Overview
🏢  Companies (Tenants)
👥  Personnel Tracking
📈  Analytics & Revenue
⚠️  Error Monitor
💬  Feedback Center
🔐  Audit & Security
🔔  Notifications
⚙️  Settings
───────────────────
[Kaan Tufan]  ●  Online
PLATFORM_ADMIN
```

---

### SAYFA 1: Dashboard Overview (Ana Sayfa)

**Amaç:** Platformun anlık sağlık durumunu, en kritik metrikleri ve acil dikkat gerektiren öğeleri tek bakışta görmek.

**Bölümler:**

#### 1A. KPI Kartları (Üst Bant — 6 kart)
```
┌──────────────┐  ┌──────────────┐  ┌──────────────┐
│ Toplam Şirket│  │ Aktif        │  │ Toplam       │
│    12        │  │ Kullanıcı    │  │ Personel     │
│  ▲ +2 bu ay  │  │    847       │  │   3,241      │
│              │  │  ▲ +12%      │  │  ▲ +8%       │
└──────────────┘  └──────────────┘  └──────────────┘
┌──────────────┐  ┌──────────────┐  ┌──────────────┐
│ Açık İş      │  │ Hata Oranı   │  │ Sistem       │
│ Emirleri     │  │ (Son 24s)    │  │ Uptime       │
│    156       │  │   0.04%      │  │  99.97%      │
│  ⚠ 12 urgent │  │  ▼ -0.02%   │  │  ● Sağlıklı  │
└──────────────┘  └──────────────┘  └──────────────┘
```

**Veri kaynağı:** `GET /api/admin/god/dashboard` + `GET /api/admin/analytics/overview`

#### 1B. Platform Aktivite Grafiği (Orta Sol — Geniş)
- Son 30 günlük login, iş emri oluşturma, bakım tamamlama trend çizgisi
- Filtreleme: 7 gün / 30 gün / 90 gün
- Chart tipi: Multi-line (Recharts `<LineChart>`)

#### 1C. Şirket Sağlık Matrisi (Orta Sağ)
- Her şirket bir satır: ad, aktif kullanıcı sayısı, son login, hata sayısı, sağlık skoru (●🟢 / ●🟡 / ●🔴)
- Kırmızı olanlar en üstte (risk sıralaması)
- Tıklanınca o şirketin detay sayfasına git

#### 1D. Gerçek Zamanlı Hata Feed'i (Alt Sol)
- Son 10 hata — severity badge (CRITICAL kırmızı, HIGH turuncu, MEDIUM sarı, LOW gri)
- Her satırda: zaman, hata mesajı, etkilenen şirket, endpoint
- "Tüm Hataları Gör →" linki

#### 1E. Son Aktiviteler (Alt Sağ)
- Platform geneli son 15 aksiyon (login, iş emri, personel ekleme, vb.)
- GodAuditLog + ActivityLog birleşimi
- Real-time güncelleme (WebSocket ile)

---

### SAYFA 2: Companies (Şirket/Tenant Yönetimi)

**Amaç:** Tüm şirketleri listeleme, yeni şirket oluşturma, şirket detaylarını inceleme, admin atama, askıya alma.

**Bölümler:**

#### 2A. Üst Bant KPI
```
┌──────────────┐  ┌──────────────┐  ┌──────────────┐  ┌──────────────┐
│ Toplam       │  │ Aktif        │  │ Askıda       │  │ Bu Ay Yeni   │
│ Şirketler    │  │ Şirketler    │  │ Şirketler    │  │ Kayıt        │
│    12        │  │    10        │  │    2         │  │    1         │
└──────────────┘  └──────────────┘  └──────────────┘  └──────────────┘
```

#### 2B. Şirket Tablosu (Ana İçerik)
- Kolonlar: Logo/Avatar, Şirket Adı, Plan, Kullanıcı Sayısı, Tesis Sayısı, Son Aktivite, Durum, Aksiyon
- Arama: İsim, subdomain, ID ile arama
- Filtre: Durum (aktif/askıda/tümü), Plan tipi
- Sıralama: İsim, kayıt tarihi, kullanıcı sayısı, son aktivite
- Pagination: 10/25/50 kayıt

#### 2C. Şirket Detay Slide-Over Panel (Sağdan açılır)
Template'teki company_management sayfasındaki sağ panel gibi:

```
┌─────────────────────────────────────┐
│  [Şirket Logosu]                    │
│  Atlantic Haulage Ltd.              │
│  ● Aktif  |  Plan: Enterprise       │
│                                     │
│  ──── Genel Bilgiler ────          │
│  Kayıt: 15 Eki 2024                │
│  Subdomain: atlantic.neryth.app    │
│  Admin: Sarah Jenkins               │
│  Email: sarah@atlantic.com          │
│                                     │
│  ──── İstatistikler ────           │
│  Kullanıcılar: 42 (38 aktif)       │
│  Tesisler: 3                        │
│  İş Emirleri: 234 (12 açık)        │
│  Son 24s Hata: 2                    │
│                                     │
│  ──── Son Olaylar ────             │
│  • Personel eklendi (2s önce)       │
│  • İş emri tamamlandı (1s önce)    │
│  • Login: admin (45dk önce)         │
│                                     │
│  [Shadow Mode]  [Askıya Al]        │
│  [Şirket Düzenle]  [Sil]           │
└─────────────────────────────────────┘
```

#### 2D. Yeni Şirket Oluşturma Modal
- Şirket adı, subdomain, plan seçimi
- Yönetici admin bilgileri (ad, email, şifre)
- Otomatik: default rank'lar, tesis tipleri, bakım tipleri oluşturulur (mevcut backend'de var)

#### 2E. Shadow Mode (Impersonation)
- Şirket satırında "👁 Shadow" butonu
- Tıklanınca şifre doğrulama modal'ı açılır
- Doğrulandıktan sonra o şirketin admin'i olarak yeni sekmede normal dashboard açılır
- Üstte kırmızı banner: "⚠ SHADOW MODE — Atlantic Haulage olarak görüntülüyorsunuz [Çıkış]"
- Tüm aksiyonlar GodAuditLog'a yazılır

**Mevcut endpoint'ler:** `GET/POST/PATCH /api/admin/tenants`, `POST /api/admin/tenants/:id/impersonate`

---

### SAYFA 3: Personnel Tracking (Personel İzleme)

**Amaç:** Tüm şirketlerdeki personeli tek yerden görme, aktivite durumlarını ve aktif oldukları saat aralıklarını takip etme.

**Bölümler:**

#### 3A. Üst Bant KPI
```
┌──────────────┐  ┌──────────────┐  ┌──────────────┐  ┌──────────────┐
│ Toplam       │  │ Bugün Aktif  │  │ Bu Hafta     │  │ Onay         │
│ Personel     │  │ Personel     │  │ Pasif        │  │ Bekleyen     │
│   3,241      │  │    412       │  │    89        │  │    7         │
└──────────────┘  └──────────────┘  └──────────────┘  └──────────────┘
```

#### 3B. Personel Tablosu
- Kolonlar: Avatar, Ad Soyad, Şirket, Rütbe/Rol, Durum (online/offline/idle), Son Giriş, Aktif Saat, Aksiyon
- Filtre: Şirket, Rol, Durum (aktif/pasif/beklemede), Sertifika durumu
- Arama: İsim, email, şirket, ID
- Satır tıklanınca detay paneli açılır

#### 3C. Aktivite Saatleri Heatmap (Önemli Feature!)
```
         00  01  02  03  04  05  06  07  08  09  10  11  12  13  14  15  16  17  18  19  20  21  22  23
Pzt      ░░  ░░  ░░  ░░  ░░  ░░  ▒▒  ██  ██  ██  ██  ██  ▓▓  ██  ██  ██  ██  ▒▒  ░░  ░░  ░░  ░░  ░░  ░░
Sal      ░░  ░░  ░░  ░░  ░░  ░░  ▒▒  ██  ██  ██  ██  ██  ▓▓  ██  ██  ██  ██  ▒▒  ░░  ░░  ░░  ░░  ░░  ░░
Çar      ...
```
- Seçilen personelin veya tüm platform kullanıcılarının saat bazlı login/aksiyon yoğunluğu
- Renk skalası: koyu = yoğun aktivite, açık = düşük
- Filtre: Şirket bazlı, rol bazlı
- **Yeni endpoint gerekli:** `GET /api/admin/god/users/activity-hours`

#### 3D. Personel Detay Panel (Sağdan açılır)
```
┌─────────────────────────────────────┐
│  [Profil Foto]                      │
│  Sarah Chen — Chief Engineer        │
│  Northern Shipping Co.              │
│  ● Aktif  |  Denizde               │
│                                     │
│  ──── Performans ────              │
│  Performans Skoru: 98.4 / 100      │
│  Eğitim: 12/12 tamamlandı          │
│  Son 30g Aksiyonlar: 234           │
│                                     │
│  ──── Sertifikalar ────            │
│  STCW ✅  |  ISM ✅  |  ISO ⏳      │
│                                     │
│  ──── Aktivite Özeti ────          │
│  Ortalama günlük aktif: 7.2 saat   │
│  En aktif saat: 09:00-12:00        │
│  Login sıklığı: 5.8/hafta          │
│                                     │
│  ──── Son Aktiviteler ────         │
│  • Bakım raporu oluşturdu (2s)     │
│  • İş emri tamamladı (5s)          │
│  • Login (bugün 08:12)             │
│                                     │
│  [Profili Görüntüle]               │
└─────────────────────────────────────┘
```

**Mevcut endpoint'ler:** `GET /api/admin/god/company/:id/users`, `GET /api/admin/analytics/users/:id/details`

---

### SAYFA 4: Analytics & Revenue (Analitik ve Gelir)

**Amaç:** Platform genelinde büyüme trendlerini, kullanıcı davranışlarını ve iş metriklerini analiz etmek.

**Bölümler:**

#### 4A. Dönem Seçici
- Son 7 gün / 30 gün / 90 gün / 12 ay / Özel aralık
- Karşılaştırma modu: "Önceki dönemle karşılaştır" toggle

#### 4B. Büyüme KPI Kartları
```
┌──────────────┐  ┌──────────────┐  ┌──────────────┐  ┌──────────────┐
│ Aylık Aktif  │  │ Yeni Kayıt   │  │ DAU/MAU      │  │ Ort. Oturum  │
│ Kullanıcı    │  │ (Bu Ay)      │  │ Oranı        │  │ Süresi       │
│   847        │  │    23        │  │  0.42        │  │  32dk        │
│  ▲ +12%      │  │  ▲ +15%      │  │  ▲ +0.05     │  │  ▼ -3dk      │
└──────────────┘  └──────────────┘  └──────────────┘  └──────────────┘
```

#### 4C. Kullanıcı Büyüme Grafiği (Geniş)
- Çift eksenli grafik: toplam kullanıcı sayısı (çubuk) + aktif kullanıcı oranı (çizgi)
- Aylık veya haftalık
- Şirket bazlı filtre

#### 4D. Şirket Bazlı Karşılaştırma Tablosu
```
Şirket              Kullanıcı  Aktif%  İş Emri  Hata  Sağlık
────────────────────────────────────────────────────────────
Atlantic Haulage      42       90%      234     2      🟢 95
Pacific Rim           18       72%      89      5      🟡 68
DeepSea Tech          6        100%     156     0      🟢 98
```

#### 4E. Feature Kullanım Haritası
- Hangi modüller en çok kullanılıyor: bakım, iş emirleri, personel yönetimi, raporlar
- Şirket bazlı breakdown
- Bar chart veya treemap

#### 4F. İş Emri Analitiği
- Tamamlanma oranı, ortalama çözüm süresi, SLA uyumu
- Bakım tipi bazlı dağılım (acil/rutin/planlı)
- Tesis bazlı iş yükü karşılaştırması

**Mevcut endpoint'ler:** `GET /api/admin/analytics/*` serisi

---

### SAYFA 5: Error Monitor (Hata İzleme)

**Amaç:** Platform genelindeki hataları gerçek zamanlı izlemek, pattern'leri tespit etmek, şirket bazlı hata analizi yapmak.

**Bölümler:**

#### 5A. Hata Özet Kartları
```
┌──────────────┐  ┌──────────────┐  ┌──────────────┐  ┌──────────────┐
│ Son 24 Saat  │  │ Son 7 Gün    │  │ CRITICAL     │  │ En Çok Hata  │
│ Hata Sayısı  │  │ Hata Sayısı  │  │ Açık Hata    │  │ Veren Şirket │
│    23        │  │    142       │  │    0         │  │ Pacific Rim  │
│  ▼ -15%      │  │  ▼ -8%       │  │  ● İyi       │  │  (34 hata)   │
└──────────────┘  └──────────────┘  └──────────────┘  └──────────────┘
```

#### 5B. Hata Trend Grafiği
- Son 7 gün / 30 gün hata sayısı (severity bazlı renkli stacked area chart)
- Spike detection: Normalin 2x üstü noktalar kırmızı ile işaretlenir

#### 5C. Gerçek Zamanlı Hata Tablosu
- Kolonlar: Zaman, Severity Badge, Hata Mesajı, Endpoint, HTTP Status, Şirket, Kullanıcı
- Filtreler: Severity (critical/high/medium/low), Şirket, Endpoint, Tarih aralığı, Tip
- Her satır genişletilebilir → stack trace, metadata, request body
- Pagination + sayfa başına kayıt seçimi
- Auto-refresh: 30 saniyede bir (veya WebSocket ile gerçek zamanlı)

#### 5D. Şirket Bazlı Hata Dağılımı
- Horizontal bar chart: Her şirketin hata sayısı
- Tıklanınca o şirkete filtre uygulanır

#### 5E. Endpoint Bazlı Hata Haritası
- Hangi API endpoint'leri en çok hata veriyor
- Tablo: Endpoint, Method, Hata Sayısı, Son Hata, Ortalama Status Code
- En problemli endpoint'ler üstte (kırmızı vurgu)

#### 5F. Hata Detay Modal
- Tıklanan hatanın tam bilgisi:
  - Stack trace (syntax highlighted)
  - Request metadata (URL, method, headers, body)
  - Kullanıcı ve şirket bilgisi
  - Aynı hatanın tekrar sayısı (deduplicate by stack hash)

**Mevcut endpoint:** `GET /api/admin/god/errors` (filtre + pagination destekli)

---

### SAYFA 6: Feedback Center (Geri Bildirim Merkezi)

**Amaç:** Tüm şirketlerden gelen feedback, şikayet ve önerileri tek merkezden yönetmek.

**Bölümler:**

#### 6A. Feedback Özet
```
┌──────────────┐  ┌──────────────┐  ┌──────────────┐  ┌──────────────┐
│ Toplam       │  │ Yeni (İnce-  │  │ Çözüm Bek-   │  │ Ortalama     │
│ Feedback     │  │ lenmemiş)    │  │ leyen         │  │ Çözüm Süresi │
│   234        │  │    12        │  │    8         │  │  2.4 gün     │
│              │  │  ⚠ Acil      │  │              │  │  ▼ İyileşme  │
└──────────────┘  └──────────────┘  └──────────────┘  └──────────────┘
```

#### 6B. Feedback Tablosu
- Kolonlar: Tip Badge (🐛 Bug / 💡 Feature / 📈 Improvement / 💭 Other), Başlık, Şirket, Gönderen, Tarih, Durum, Öncelik
- Filtreler: Tip, Durum (new/reviewed/in_progress/resolved/dismissed), Şirket
- Sıralama: Tarih, öncelik, şirket

#### 6C. Feedback Detay Panel (Sağdan açılır)
```
┌─────────────────────────────────────┐
│  🐛 Bug Report                      │
│  "Dashboard yüklenme sorunu"        │
│                                     │
│  Gönderen: Ahmet Yılmaz            │
│  Şirket: Pacific Rim Logistics     │
│  Tarih: 5 Nisan 2026, 14:32        │
│  Durum: [NEW ▼]                    │
│                                     │
│  ──── Açıklama ────                │
│  Dashboard sayfası 10 saniyeden     │
│  fazla yüklenme süresi gösteriyor.  │
│  Chrome 120, MacOS Sonoma.          │
│                                     │
│  ──── Admin Notu ────              │
│  [                                  ]
│  [  Not ekle...                    ]
│  [                                  ]
│  [Notu Kaydet]                     │
│                                     │
│  ──── Geçmiş ────                  │
│  • Oluşturuldu (5 Nis, 14:32)      │
│  • Reviewed by Kaan (5 Nis, 16:00) │
│                                     │
│  [Durum Değiştir]  [Geri Bildir]   │
└─────────────────────────────────────┘
```

#### 6D. Feedback Trend Grafiği
- Haftalık feedback sayısı (tip bazlı stacked bar)
- Bug vs Feature Request oranı trendi

**Mevcut endpoint'ler:** `GET /api/admin/analytics/feedback`, `GET/PATCH /api/feedback/*`

---

### SAYFA 7: Audit & Security (Denetim ve Güvenlik)

**Amaç:** Tüm admin aksiyonlarını, login denemelerini, impersonation log'larını ve güvenlik olaylarını takip etmek.

**Bölümler:**

#### 7A. Güvenlik Özet
```
┌──────────────┐  ┌──────────────┐  ┌──────────────┐  ┌──────────────┐
│ Aktif        │  │ Başarısız    │  │ Son Shadow   │  │ 2FA Etkin    │
│ Oturumlar    │  │ Login (24s)  │  │ Mode         │  │ Kullanıcı %  │
│    156       │  │    3         │  │  2s önce     │  │   45%        │
└──────────────┘  └──────────────┘  └──────────────┘  └──────────────┘
```

#### 7B. God Audit Log Tablosu
- GodAuditLog kayıtları: IMPERSONATE, VIEW_COMPANY, VIEW_ERRORS, VIEW_USER_SESSION vb.
- Kolonlar: Zaman, Admin, Aksiyon, Hedef Şirket, Hedef Kullanıcı, IP, Detay
- Filtre: Aksiyon tipi, admin, tarih aralığı

#### 7C. Admin Audit Log Tablosu
- AdminAuditLog: TENANT_CREATE, TENANT_SUSPEND, DOMAIN_VERIFY vb.
- Platform yönetim aksiyonları

#### 7D. Aktif Oturumlar Listesi
- Tüm aktif oturumlar: kullanıcı, şirket, IP, cihaz, başlangıç zamanı, son aktivite
- "Oturumu Sonlandır" butonu
- Şüpheli oturum uyarıları (farklı IP'den eşzamanlı login gibi)

#### 7E. Login Aktivite Grafiği
- Saat bazlı login dağılımı (başarılı vs başarısız)
- Coğrafi dağılım (IP bazlı — opsiyonel)

**Mevcut endpoint'ler:** `GET /api/admin/god/sessions`, `GET /api/admin/analytics/activity-logs`

---

### SAYFA 8: Notifications (Bildirimler)

**Amaç:** Platform genelindeki kritik olayların bildirimlerini yönetmek ve tenant admin'lere duyuru göndermek.

**Bölümler:**

#### 8A. Bildirim Listesi
Template'teki notifications_center sayfasına benzer yapı:
- Kategori filtreleri: Tümü, Okunmamış, Sistem Uyarıları, Şirket Olayları, Kullanıcı Aksiyonları
- Her bildirim: ikon, başlık, açıklama, zaman, aksiyon butonları
- "Tümünü Okundu İşaretle" butonu

#### 8B. Bildirim Tipleri
- **Sistem Uyarıları:** Yüksek hata oranı, DB yavaşlaması, servis kesintisi
- **Şirket Olayları:** Yeni kayıt, subscription değişikliği, askıya alma
- **Kullanıcı Aksiyonları:** Yeni admin atanması, toplu personel ekleme
- **Feedback:** Yeni kritik bug report'u

#### 8C. Duyuru Gönderme
- "Yeni Duyuru" butonu → modal:
  - Hedef: Tüm şirketler / Seçili şirketler
  - Başlık, içerik (rich text)
  - Öncelik: Normal / Önemli / Acil
  - Zamanlama: Hemen / İleri tarih
- **Yeni endpoint gerekli:** `POST /api/admin/god/announcements`

---

### SAYFA 9: Settings (Ayarlar)

**Amaç:** God Dashboard ayarları, profil yönetimi, platform konfigürasyonu.

**Bölümler:**

#### 9A. Profil Ayarları
- Ad, email, avatar
- Şifre değiştirme
- 2FA etkinleştirme/devre dışı bırakma

#### 9B. Bildirim Tercihleri
- Email bildirimleri: Kritik hatalar, yeni şirket kaydı, feedback
- Push bildirimleri (opsiyonel)
- Bildirim sıklığı: Anında / Günlük özet / Haftalık özet

#### 9C. Platform Ayarları
- Varsayılan plan ayarları
- Yeni şirket oluşturma varsayılanları (default rank'lar, tesis tipleri)
- Rate limit konfigürasyonu
- Bakım modu toggle

#### 9D. API Bilgileri
- Platform API durumu
- Webhook konfigürasyonu (opsiyonel)

---

## 6. Ek Feature'lar (Web Araştırmasından)

### 6.1 Şirket Sağlık Skoru (Health Score)
Her şirket için 0-100 arası bileşik skor:

```
Sağlık Skoru = (
  Aktif Kullanıcı Oranı × 0.25 +
  Login Sıklığı × 0.20 +
  Feature Kullanım Oranı × 0.20 +
  İş Emri Tamamlama × 0.15 +
  Hata Oranı (ters) × 0.10 +
  Feedback Sentiment × 0.10
) × 100
```

Skorlar:
- 🟢 80-100: Sağlıklı
- 🟡 50-79: Dikkat gerekli
- 🔴 0-49: Risk altında

### 6.2 Kullanıcı Engagement Skoru
Bireysel kullanıcı bazında:
- DAU/MAU oranı
- Ortalama oturum süresi
- Feature kullanım çeşitliliği
- Login sıklığı
- Son aktiviteden bu yana geçen süre

### 6.3 Anomali Tespiti
- Ani hata spike'ı: Son 1 saatteki hata sayısı > son 24 saat ortalamasının 2 katı → uyarı
- Alışılmadık login: Farklı IP/cihazdan gece yarısı login → güvenlik uyarısı
- Aktivite düşüşü: Bir şirketin haftalık aktivitesi %50'den fazla düştüyse → bildirim

### 6.4 Karşılaştırmalı Analiz
- Şirketler arası benchmark: "Bu şirketin feature kullanımı cohort ortalamasının %30 altında"
- Dönem karşılaştırması: Bu ay vs geçen ay, bu çeyrek vs geçen çeyrek

### 6.5 Export & Raporlama
- CSV export: Şirket listesi, personel listesi, hata logları, feedback
- PDF rapor: Aylık platform özet raporu
- Zamanlanmış rapor: Haftalık email ile platform durumu özeti

### 6.6 Komut Paleti (Cmd+K)
- Hızlı navigasyon: Sayfa ara, şirket ara, personel ara
- Hızlı aksiyon: Shadow mode, şirket oluştur, hata filtrele
- Keyboard-first deneyim

---

## 7. Sayfa Akış Şeması

```
┌─────────────────────────────────────────────────────────────────┐
│                     GOD DASHBOARD                                │
│                                                                  │
│  ┌──────────────┐                                               │
│  │  Login Page   │ ─── AdminUser auth ──→ Dashboard Overview     │
│  └──────────────┘                                               │
│                                                                  │
│  Dashboard Overview ──→ Company'ye tıkla ──→ Companies          │
│                     ──→ Hata kartı       ──→ Error Monitor      │
│                     ──→ Aktivite         ──→ Audit & Security   │
│                                                                  │
│  Companies ──→ Şirket detay ──→ Slide-over panel               │
│            ──→ Shadow mode   ──→ Normal dashboard (yeni sekme)  │
│            ──→ Personel      ──→ Personnel Tracking             │
│                                                                  │
│  Personnel ──→ Kişi detay   ──→ Slide-over panel               │
│            ──→ Heatmap      ──→ Aktivite saatleri              │
│            ──→ Şirket filtre──→ O şirketin personeli           │
│                                                                  │
│  Analytics ──→ Şirket detay ──→ Companies                      │
│            ──→ Export        ──→ CSV/PDF download               │
│                                                                  │
│  Error Monitor ──→ Hata detay ──→ Modal (stack trace)          │
│                ──→ Şirket     ──→ Companies                    │
│                                                                  │
│  Feedback ──→ Feedback detay ──→ Slide-over panel              │
│           ──→ Yanıtla        ──→ Admin note                    │
│                                                                  │
│  Audit ──→ Log detay    ──→ Modal                              │
│        ──→ Oturum sil   ──→ Confirmation dialog                │
│                                                                  │
│  Notifications ──→ Duyuru gönder ──→ Modal                     │
│                                                                  │
│  Settings ──→ Profil güncelle                                   │
│           ──→ Platform ayarları                                  │
└─────────────────────────────────────────────────────────────────┘
```

---

## 8. Implementasyon Yol Haritası

### Faz 1: Temel Altyapı (1-2 hafta)
1. God Dashboard React projesi scaffold (Vite + TS + Tailwind)
2. Obsidian Command tema tokenleri ve global stiller
3. Layout: Sidebar + TopBar + Content area
4. Auth: Login sayfası + AdminUser authentication
5. API client (Axios interceptors, token management)
6. Route yapısı (React Router)

### Faz 2: Core Sayfalar (2-3 hafta)
1. Dashboard Overview (KPI kartları, grafikler, feed)
2. Companies (tablo, detay panel, CRUD)
3. Personnel Tracking (tablo, detay panel)
4. Error Monitor (tablo, filtreler, detay modal)

### Faz 3: Analitik ve İleri Sayfalar (2-3 hafta)
1. Analytics & Revenue (grafikler, karşılaştırma)
2. Feedback Center (tablo, detay panel, admin note)
3. Audit & Security (log tabloları, oturum yönetimi)
4. Notifications (bildirim listesi, duyuru gönderme)
5. Settings (profil, platform ayarları)

### Faz 4: İleri Özellikler (1-2 hafta)
1. Aktivite saatleri heatmap + backend endpoint
2. Sağlık skoru hesaplama + backend endpoint
3. WebSocket real-time (hata stream, aktivite feed)
4. Komut paleti (Cmd+K)
5. Export/rapor motoru
6. Anomali tespiti ve uyarılar

### Faz 5: Polish & Testing (1 hafta)
1. Responsive tasarım (tablet desteği)
2. Loading states, error states, empty states
3. Animasyonlar ve geçişler
4. E2E testler (Playwright)
5. Performance optimizasyonu (lazy loading, virtualization)

---

## 9. Dosya Yapısı Detayı

```
god-dashboard/
├── public/
│   ├── favicon.ico
│   └── neryth-god-logo.svg
├── src/
│   ├── api/
│   │   ├── client.ts                 # Axios instance + interceptors
│   │   ├── auth.ts                   # Login, logout, token refresh
│   │   ├── companies.ts              # Tenant CRUD
│   │   ├── personnel.ts              # Personnel queries
│   │   ├── errors.ts                 # Error tracking
│   │   ├── analytics.ts              # Analytics endpoints
│   │   ├── feedback.ts               # Feedback CRUD
│   │   ├── audit.ts                  # Audit logs
│   │   └── godDashboard.ts           # God-specific endpoints
│   ├── components/
│   │   ├── ui/                       # Base UI components
│   │   │   ├── Button.tsx
│   │   │   ├── Card.tsx
│   │   │   ├── GlassCard.tsx
│   │   │   ├── Badge.tsx
│   │   │   ├── Table.tsx
│   │   │   ├── Modal.tsx
│   │   │   ├── SlideOver.tsx
│   │   │   ├── Input.tsx
│   │   │   ├── Select.tsx
│   │   │   ├── Tabs.tsx
│   │   │   ├── Tooltip.tsx
│   │   │   ├── Spinner.tsx
│   │   │   └── EmptyState.tsx
│   │   ├── charts/                   # Chart wrappers
│   │   │   ├── LineChart.tsx
│   │   │   ├── BarChart.tsx
│   │   │   ├── AreaChart.tsx
│   │   │   ├── PieChart.tsx
│   │   │   ├── Heatmap.tsx
│   │   │   └── Sparkline.tsx
│   │   ├── layout/
│   │   │   ├── Sidebar.tsx
│   │   │   ├── TopBar.tsx
│   │   │   ├── DashboardLayout.tsx
│   │   │   └── CommandPalette.tsx
│   │   └── shared/
│   │       ├── KPICard.tsx
│   │       ├── StatusBadge.tsx
│   │       ├── HealthScore.tsx
│   │       ├── ActivityFeed.tsx
│   │       ├── FilterBar.tsx
│   │       ├── SearchInput.tsx
│   │       ├── DateRangePicker.tsx
│   │       ├── Pagination.tsx
│   │       └── ConfirmDialog.tsx
│   ├── hooks/
│   │   ├── useAuth.ts
│   │   ├── useCompanies.ts
│   │   ├── usePersonnel.ts
│   │   ├── useErrors.ts
│   │   ├── useAnalytics.ts
│   │   ├── useFeedback.ts
│   │   ├── useAudit.ts
│   │   ├── useWebSocket.ts
│   │   └── useCommandPalette.ts
│   ├── pages/
│   │   ├── Login.tsx
│   │   ├── DashboardOverview.tsx
│   │   ├── Companies.tsx
│   │   ├── PersonnelTracking.tsx
│   │   ├── Analytics.tsx
│   │   ├── ErrorMonitor.tsx
│   │   ├── FeedbackCenter.tsx
│   │   ├── AuditSecurity.tsx
│   │   ├── Notifications.tsx
│   │   └── Settings.tsx
│   ├── stores/
│   │   ├── authStore.ts
│   │   ├── themeStore.ts
│   │   └── notificationStore.ts
│   ├── utils/
│   │   ├── formatters.ts             # Tarih, sayı, para birimi
│   │   ├── constants.ts              # Sabitler
│   │   └── healthScore.ts            # Sağlık skoru hesaplama
│   ├── styles/
│   │   ├── globals.css               # Tema değişkenleri, base stiller
│   │   └── glass.css                 # Glassmorphism utility class'ları
│   ├── types/
│   │   ├── api.ts                    # API response tipleri
│   │   ├── company.ts
│   │   ├── user.ts
│   │   ├── error.ts
│   │   ├── feedback.ts
│   │   └── analytics.ts
│   ├── App.tsx
│   ├── Router.tsx
│   └── main.tsx
├── index.html
├── vite.config.ts
├── tailwind.config.ts
├── tsconfig.json
└── package.json
```

---

## 10. Backend Yeni Endpoint'ler (Detay)

### 10.1 Kullanıcı Aktivite Saatleri
```typescript
// GET /api/admin/god/users/activity-hours
// Query: ?companyId=&userId=&period=7d|30d
// Response:
{
  "heatmap": [
    { "day": 0, "hour": 0, "count": 12 },  // Pzt 00:00 — 12 aksiyon
    { "day": 0, "hour": 1, "count": 3 },
    // ... 7 gün × 24 saat = 168 veri noktası
  ],
  "peakHours": { "start": 9, "end": 17 },
  "averageDailyActive": 7.2,
  "totalActions": 1234
}
```

### 10.2 Sistem Sağlığı
```typescript
// GET /api/admin/god/system-health
// Response:
{
  "uptime": 99.97,
  "uptimeSeconds": 864000,
  "memory": {
    "used": 512,       // MB
    "total": 2048,     // MB
    "percentage": 25
  },
  "cpu": {
    "percentage": 15,
    "loadAverage": [1.2, 0.9, 0.8]
  },
  "database": {
    "activeConnections": 12,
    "maxConnections": 100,
    "avgQueryTime": 45    // ms
  },
  "api": {
    "requestsLast24h": 45000,
    "avgResponseTime": 120,  // ms
    "errorRate": 0.04        // %
  }
}
```

### 10.3 Şirket Sağlık Skoru
```typescript
// GET /api/admin/god/companies/:id/health-score
// Response:
{
  "score": 85,
  "grade": "healthy",     // healthy | attention | risk
  "breakdown": {
    "activeUserRatio": { "score": 90, "weight": 0.25 },
    "loginFrequency": { "score": 82, "weight": 0.20 },
    "featureAdoption": { "score": 78, "weight": 0.20 },
    "workOrderCompletion": { "score": 92, "weight": 0.15 },
    "errorRate": { "score": 95, "weight": 0.10 },
    "feedbackSentiment": { "score": 70, "weight": 0.10 }
  },
  "trend": "improving",   // improving | stable | declining
  "alerts": []
}
```

### 10.4 Toplu Bildirim
```typescript
// POST /api/admin/god/announcements
// Body:
{
  "title": "Planlı Bakım Bildirimi",
  "content": "12 Nisan 2026 saat 02:00-04:00 arası sistem bakımı yapılacaktır.",
  "priority": "important",  // normal | important | urgent
  "targetCompanyIds": [],    // boş = tüm şirketler
  "scheduledAt": null        // null = hemen
}
```

### 10.5 Export
```typescript
// GET /api/admin/god/export/:type?format=csv|json
// :type = companies | users | errors | feedback
// Response: Binary file stream
```

---

## 11. Güvenlik Kontrolleri

| Kontrol | Detay |
|---------|-------|
| **Auth** | AdminUser JWT token, `type: 'admin'` |
| **Yetki** | `authenticateAdmin` + `requirePlatformAdmin` middleware zinciri |
| **Rate Limit** | God endpoint'leri: 30/15dk, Analytics: 60/15dk |
| **Audit** | Her aksiyon GodAuditLog'a yazılır |
| **Impersonation** | Şifre re-verification + 15dk TTL + log |
| **CORS** | God Dashboard origin'i whitelist'e eklenecek |
| **Session** | Token'da `exp` kontrolü, refresh token mekanizması |
| **IP Whitelist** | Opsiyonel: Sadece belirli IP'lerden erişim (prod için önerilir) |

---

## 12. Template'ten Alınacak Tasarım Pattern'leri

Template analizi sonucu God Dashboard'a uyarlanacak component'ler:

| Template Pattern | God Dashboard'da Kullanım |
|------------------|--------------------------|
| Glassmorphic stat kartları | KPI kartları (ama Obsidian renkleriyle) |
| Sol border accent çizgisi | Severity göstergesi (kırmızı/turuncu/yeşil) |
| Sağdan açılan slide-over panel | Şirket detay, personel detay, feedback detay |
| Filtreleme bar'ı (dropdown + pill) | Tüm tablo sayfalarında |
| Alternating row renkleri (border yok) | Data table'larda |
| Progress bar (SLA metrikleri) | İş emri tamamlama oranları |
| Notification kartları (ikon + aksiyon) | Bildirim sayfası |
| Bento grid KPI layoutu (4 kolon) | Tüm sayfa üst bantları |
| Tonal surface hierarchy (border yerine renk farkı) | Tüm layout |

---

## 13. Özet

Bu plan, Neryth God Dashboard için:
- **9 ana sayfa** tanımlar (Login + 8 dashboard sayfası + Settings)
- **Mevcut 15+ backend endpoint'i** kullanır
- **5 yeni endpoint** gerektirir
- **Obsidian Command** özel temasıyla farklı bir görsel kimlik sunar
- **5 fazlı** implementasyon yol haritası çizer (~7-11 hafta)
- **6 ek feature** (sağlık skoru, heatmap, anomali tespiti, benchmark, export, komut paleti) ile zenginleştirilir

Sonraki adım: Bu planın onaylanması durumunda `neryth_analyst` (A1) spec'leri üretir, ardından implementasyon agent'ları (A2/A6) kodlamaya başlar.
