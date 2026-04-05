# Neryth — Rol & Yetki Sistemi Yeniden Yapılandırma Planı

**Tarih:** 2026-04-04
**Durum:** TASARIM AŞAMASI
**Yazar:** Kaan + Claude (A1 Analyst)

---

## 1. MEVCUT DURUM ANALİZİ

### 1.1 Şu Anki Rol Mimarisi

```
Platform Seviyesi (AdminUser tablosu)
├── PLATFORM_ADMIN    → Tüm tenant'ları yönetir
└── PLATFORM_SUPPORT  → Sınırlı yetki (henüz implemente değil)

Şirket Seviyesi (User tablosu + Rank modeli)
├── SYSTEM_ADMIN      → Şirket admini, tam yetki
└── PERSONNEL         → Personel, rank-bazlı dinamik yetkiler
    ├── Chief Engineer   (level: 1, canApprove: true)
    ├── 2nd Engineer     (level: 2, canApprove: false)
    ├── 3rd Engineer     (level: 3, canApprove: false)
    ├── ETO              (level: 4, canApprove: false)
    └── Cadet Engineer   (level: 5, canApprove: false)
```

### 1.2 Mevcut Dosyalar ve Sorumlulukları

| Dosya | Sorumluluk |
|-------|-----------|
| `backend/prisma/schema.prisma` | AdminRole, UserRole enum'ları; AdminUser, User, Rank, Company modelleri |
| `backend/src/middleware/auth.ts` | resolveTenant, authenticate, authenticateAdmin, authorize, hasPermission, canApprove |
| `backend/src/routes/admin.ts` | Platform admin dashboard, tenant CRUD, impersonation (temel) |
| `backend/src/routes/auth.ts` | Login, register, token refresh, email verification |
| `backend/src/routes/personnel.ts` | Personel CRUD (sadece SYSTEM_ADMIN erişimi) |
| `backend/src/routes/ranks.ts` | Rank CRUD |
| `backend/src/config/tenantPrisma.ts` | Tenant-scoped Prisma extensions |
| `shared/types/index.ts` | UserRole, AdminRole, PERMISSIONS sabitleri |
| `frontend/src/store/authStore.ts` | Frontend auth state, isAdmin, hasPermission helpers |
| `frontend/src/App.tsx` | ProtectedRoute, AdminRoute guard bileşenleri |

### 1.3 Tespit Edilen Eksiklikler

1. **God rolü görünür:** Mevcut PLATFORM_ADMIN ayrı bir `admin.yourdomain.com` domain'inde çalışıyor, ayrı JWT tipi kullanıyor. Şirket içine "gizlice" giremiyor.
2. **Impersonation sınırlı:** Mevcut `/admin/tenants/:id/impersonate` endpoint'i sadece şirketin SYSTEM_ADMIN'ini taklit edebiliyor. Herhangi bir kullanıcıyı taklit edemiyor.
3. **Shadow audit eksik:** Impersonation sırasında şirketin kendi audit log'una yazılıp yazılmadığı kontrol edilmiyor.
4. **Error tracking yok:** Başarısız login denemeleri `LoginAttempt` tablosunda var ama bunları şirket bazlı gösteren bir dashboard yok.
5. **Şef Mühendis yönetim yetkisi yok:** Rank modeline `canManagePersonnel` gibi bir yönetim yetkisi tanımlı değil. Personel yönetimi sadece SYSTEM_ADMIN'de.
6. **Hiyerarşik yetki delegasyonu yok:** Bir rank, altındaki rank'lara yetki atayamıyor.

---

## 2. HEDEF ROL MİMARİSİ

### 2.1 Yeni Hiyerarşi

```
GOD SEVİYESİ (Görünmez — Hiçbir şirket bilmeyecek)
┌─────────────────────────────────────────────────────────────┐
│  God (Platform Owner — Kaan & Ortak)                        │
│  ├── Tüm şirketleri ve içerisini görebilir                 │
│  ├── Herhangi bir kullanıcıyı taklit edebilir (shadow)      │
│  ├── Hata logları, login hataları, kayıt sorunlarını izler  │
│  ├── Şirket audit log'unda İZ BIRAKMAZ                     │
│  └── Kendi audit log'u ayrı tutulur (AdminAuditLog)         │
└─────────────────────────────────────────────────────────────┘

ŞİRKET SEVİYESİ (Her şirket kendi piramidini görür)
┌─────────────────────────────────────────────────────────────┐
│  Şirket Yöneticisi (SYSTEM_ADMIN — Şirket God'ı)           │
│  ├── Şirketteki her şeye tam yetkili                        │
│  ├── Rank'ları oluşturur, yetkileri belirler                │
│  ├── Şef Mühendis atar                                      │
│  └── Personel yönetimi                                      │
│                                                              │
│  Şef Mühendis (Rank: canManagePersonnel = true)             │
│  ├── Kendi altındaki rank'ları yönetir                      │
│  ├── Personel oluşturabilir (kendi seviyesinin altı)        │
│  ├── Yetki atayabilir (kendi yetkilerini aşamaz)            │
│  └── Bakım onaylama yetkisi                                 │
│                                                              │
│  Mühendis 1. Sınıf (Rank level: 2)                         │
│  ├── Atanmış yetkiler dahilinde çalışır                     │
│  └── Kendinden düşük seviyeyi yönetebilir (opsiyonel)      │
│                                                              │
│  Mühendis 2. Sınıf (Rank level: 3)                         │
│  ├── Atanmış yetkiler dahilinde çalışır                     │
│  └── Sadece kendi görevleri                                 │
│                                                              │
│  Mühendis 3. Sınıf (Rank level: 4)                         │
│  └── En düşük yetki seviyesi                                │
└─────────────────────────────────────────────────────────────┘
```

### 2.2 Karar Tablosu

| Tasarım Kararı | Seçim | Neden |
|-----------------|-------|-------|
| Şef Mühendis implementasyonu | Rank modeli güçlendirme (Seçenek B) | Her şirket kendi hiyerarşisini özelleştirebilir, enum değişikliği gerekmez |
| God görünürlüğü | Tamamen görünmez (shadow mode) | Test aşaması izleme amacıyla, şirketler farkında olmayacak |
| God kapasitesi | Impersonation + Dashboard | Hem kullanıcı deneyimini görebilmeli hem de metrikleri izleyebilmeli |
| Schema değişikliği | Onaylandı | Yeni alanlar ve tablolar eklenecek |

---

## 3. DETAYLI TEKNİK PLAN

### FAZA 1: Schema Değişiklikleri (Prisma)

#### 3.1.1 Rank Modeline Yeni Alanlar

```prisma
model Rank {
  id          String     @id @default(uuid())
  name        String
  level       Int        @default(0)
  canApprove  Boolean    @default(false)
  department  Department @default(GENERAL)
  permissions String[]   @default([])

  // ─── YENİ ALANLAR ───
  canManagePersonnel  Boolean @default(false)   // Personel yönetim yetkisi
  maxManageableLevel  Int?                       // Yönetebileceği max rank level (null = yönetemez)
  canAssignPermissions Boolean @default(false)  // Yetki atama yetkisi
  canCreateRanks      Boolean @default(false)   // Yeni rank oluşturabilir mi
  // ─────────────────────

  createdAt DateTime @default(now())
  updatedAt DateTime @updatedAt

  companyId String
  company   Company @relation(fields: [companyId], references: [id])

  users User[]

  @@unique([name, companyId])
  @@index([companyId])
  @@map("ranks")
}
```

**Yeni Alanların Açıklamaları:**

| Alan | Tip | Varsayılan | Açıklama |
|------|-----|-----------|----------|
| `canManagePersonnel` | Boolean | false | Bu rank'taki kullanıcı personel CRUD yapabilir mi |
| `maxManageableLevel` | Int? | null | Bu rank'ın yönetebileceği en yüksek (numerik) level. Örn: Chief Engineer (level 1) `maxManageableLevel: 5` ise level 2-5 arası herkesi yönetebilir |
| `canAssignPermissions` | Boolean | false | Alt rank'lara yetki atayabilir mi (kendi yetkilerini aşamaz) |
| `canCreateRanks` | Boolean | false | Yeni rank oluşturabilir mi (maxManageableLevel altında) |

**Yetki Kaskad Kuralı:**
```
Kural: Bir kullanıcı ASLA kendi rank level'ından düşük (numerik olarak küçük)
       bir kullanıcıya yetki atayamaz ve kendi sahip olmadığı bir yetkiyi veremez.

Örnek:
  Chief Engineer (level: 1, permissions: [A, B, C, D])
    → 2nd Engineer'a (level: 2) A, B, C verebilir ama E veremez (kendinde yok)
    → Başka Chief Engineer'a (level: 1) yetki atayamaz (kendi seviyesi)
```

#### 3.1.2 GodAuditLog Tablosu (Yeni)

Mevcut `AdminAuditLog` tablosu şirketler tarafından görülebilir durumda (admin panel üzerinden). God'ın izleme aktivitelerini tamamen gizli tutmak için ayrı bir tablo:

```prisma
model GodAuditLog {
  id              String   @id @default(uuid())
  action          String   // IMPERSONATE, VIEW_COMPANY, VIEW_ERRORS, VIEW_USER_SESSION, etc.
  adminUserId     String
  adminUser       AdminUser @relation("GodAuditLogs", fields: [adminUserId], references: [id])
  targetCompanyId String?
  targetUserId    String?
  description     String
  metadata        Json?    // { impersonatedAs: userId, duration: "12m", pagesVisited: [...] }
  ipAddress       String?
  userAgent       String?
  sessionId       String?  // İmpersonation session tracking
  createdAt       DateTime @default(now())

  @@index([adminUserId])
  @@index([targetCompanyId])
  @@index([createdAt])
  @@map("god_audit_logs")
}
```

#### 3.1.3 ErrorTrackingLog Tablosu (Yeni)

Şirket bazlı hata izleme — sadece God görebilir:

```prisma
model ErrorTrackingLog {
  id          String   @id @default(uuid())
  type        String   // LOGIN_FAILED, REGISTRATION_ERROR, API_ERROR, PERMISSION_DENIED, TOKEN_EXPIRED, etc.
  severity    String   @default("info") // info, warning, error, critical
  message     String
  stackTrace  String?
  endpoint    String?  // /api/auth/login
  method      String?  // POST
  statusCode  Int?     // 401, 403, 500
  userId      String?  // Hangi kullanıcı hatayı aldı (varsa)
  companyId   String?  // Hangi şirkette oldu
  ipAddress   String?
  userAgent   String?
  metadata    Json?    // { attemptedEmail: "...", errorCode: "INVALID_PASSWORD", etc. }
  createdAt   DateTime @default(now())

  @@index([companyId])
  @@index([type])
  @@index([severity])
  @@index([createdAt])
  @@index([companyId, type, createdAt])
  @@map("error_tracking_logs")
}
```

#### 3.1.4 AdminUser Modeline God İlişkisi Ekleme

```prisma
model AdminUser {
  id           String    @id @default(uuid())
  email        String    @unique
  passwordHash String
  name         String
  role         AdminRole @default(PLATFORM_ADMIN)
  isActive     Boolean   @default(true)
  lastLoginAt  DateTime?
  createdAt    DateTime  @default(now())
  updatedAt    DateTime  @updatedAt

  auditLogs    AdminAuditLog[]
  godAuditLogs GodAuditLog[]    @relation("GodAuditLogs")  // ← YENİ

  @@map("admin_users")
}
```

#### 3.1.5 PERMISSIONS Sabitine Yeni İzinler

```typescript
// shared/types/index.ts — PERMISSIONS objesine eklenecekler
export const PERMISSIONS = {
  // ... mevcut izinler ...

  // ─── YENİ: Personel Yönetim İzinleri ───
  PERSONNEL_VIEW: 'PERSONNEL_VIEW',           // Personel listesini görme
  PERSONNEL_CREATE: 'PERSONNEL_CREATE',       // Yeni personel oluşturma
  PERSONNEL_UPDATE: 'PERSONNEL_UPDATE',       // Personel bilgilerini güncelleme
  PERSONNEL_DEACTIVATE: 'PERSONNEL_DEACTIVATE', // Personel deaktif etme
  PERSONNEL_RESET_PASSWORD: 'PERSONNEL_RESET_PASSWORD', // Şifre sıfırlama

  // ─── YENİ: Rank Yönetim İzinleri ───
  RANK_VIEW: 'RANK_VIEW',                     // Rank listesini görme
  RANK_CREATE: 'RANK_CREATE',                 // Yeni rank oluşturma
  RANK_UPDATE: 'RANK_UPDATE',                 // Rank güncelleme
  RANK_DELETE: 'RANK_DELETE',                 // Rank silme

  // ─── YENİ: Facility Atama İzinleri ───
  ASSIGNMENT_MANAGE: 'ASSIGNMENT_MANAGE',     // Facility/Part ataması yönetme
} as const;
```

---

### FAZA 2: Backend — God Mekanizması

#### 3.2.1 Impersonation Geliştirmesi

**Dosya:** `backend/src/routes/admin.ts`

Mevcut impersonation endpoint'i geliştirilecek:

```typescript
// MEVCUT: Sadece SYSTEM_ADMIN'i taklit edebiliyor
// YENİ: Herhangi bir kullanıcıyı taklit edebilecek

// POST /api/admin/tenants/:id/impersonate
// Body: { targetUserId?: string }  ← Belirtilmezse SYSTEM_ADMIN seçilir
```

**Değişiklikler:**

1. `targetUserId` parametresi eklenmesi — belirli bir kullanıcıyı taklit etme
2. JWT payload'a `isGodSession: true` flag'i eklenmesi
3. Token süresi 2 saat (mevcut)
4. GodAuditLog'a yazılması (AdminAuditLog yerine)
5. Impersonation token'ı ile yapılan isteklerde şirketin ActivityLog'una YAZILMAMASI

**JWT Payload (Impersonation):**
```typescript
{
  userId: targetUser.id,        // Taklit edilen kullanıcı
  email: targetUser.email,
  role: targetUser.role,
  companyId: targetUser.companyId,
  type: 'impersonation',        // Mevcut — zaten var
  godAdminId: adminUser.id,     // ← YENİ: God'ın kendi ID'si
  isGodSession: true             // ← YENİ: Shadow session flag'i
}
```

#### 3.2.2 Shadow Mode — Audit Log Filtreleme

**Dosya:** `backend/src/middleware/auth.ts`

`authenticate()` middleware'inde impersonation token algılandığında:

```typescript
// authenticate middleware içinde:
if (decoded.type === 'impersonation' && decoded.isGodSession) {
    req.isGodSession = true;
    req.godAdminId = decoded.godAdminId;
}
```

**Dosya:** `backend/src/middleware/activityLogger.ts` (yeni veya mevcut)

Activity log yazma mantığında:

```typescript
// Activity log yazarken kontrol:
if (req.isGodSession) {
    // Şirketin ActivityLog'una YAZMA
    // Bunun yerine GodAuditLog'a yaz (opsiyonel, detaylı izleme için)
    return;
}
```

#### 3.2.3 God Dashboard API Endpoint'leri

**Dosya:** `backend/src/routes/admin.ts` — Yeni endpoint'ler

```
GET  /api/admin/god/dashboard
     → Tüm şirketlerin özet istatistikleri
     → Toplam hata sayıları, kategorik dağılım
     → Aktif oturum sayıları

GET  /api/admin/god/errors
     → ErrorTrackingLog tablosundan sorgulama
     → Filtreler: companyId, type, severity, dateRange
     → Sayfalama destekli

GET  /api/admin/god/errors/realtime
     → SSE (Server-Sent Events) ile gerçek zamanlı hata stream'i
     → Kritik hatalar anında bildirilir

GET  /api/admin/god/company/:id/activity
     → Belirli bir şirketin tüm aktivitelerini görme
     → Login/logout, CRUD operasyonları, hatalar

GET  /api/admin/god/company/:id/users
     → Belirli bir şirketteki tüm kullanıcıları görme
     → Son login tarihi, aktif oturum sayısı, hata sayısı

GET  /api/admin/god/sessions
     → Tüm şirketlerdeki aktif oturumları görme
     → Hangi kullanıcı nereden bağlı

POST /api/admin/god/impersonate
     → Geliştirilmiş impersonation
     → Body: { companyId, targetUserId? }
     → Shadow session oluşturma
```

#### 3.2.4 Error Tracking Middleware

**Dosya:** `backend/src/middleware/errorTracker.ts` (YENİ)

Her API hatasında otomatik olarak ErrorTrackingLog'a yazan middleware:

```typescript
export const errorTracker = async (
    err: Error,
    req: Request,
    res: Response,
    next: NextFunction
) => {
    // God session'larını loglamaz
    if (req.isGodSession) {
        next(err);
        return;
    }

    await prisma.errorTrackingLog.create({
        data: {
            type: categorizeError(err, res.statusCode),
            severity: getSeverity(res.statusCode),
            message: err.message,
            stackTrace: process.env.NODE_ENV !== 'production' ? err.stack : undefined,
            endpoint: req.originalUrl,
            method: req.method,
            statusCode: res.statusCode,
            userId: req.user?.id || null,
            companyId: req.tenantId || null,
            ipAddress: req.ip,
            userAgent: req.headers['user-agent'],
            metadata: {
                // Login hataları için ek bilgi
                attemptedEmail: req.body?.email,
                errorCode: (err as any).code
            }
        }
    });

    next(err);
};

function categorizeError(err: Error, statusCode: number): string {
    if (statusCode === 401) return 'AUTH_FAILED';
    if (statusCode === 403) return 'PERMISSION_DENIED';
    if (statusCode === 404) return 'NOT_FOUND';
    if (statusCode === 409) return 'CONFLICT';
    if (statusCode === 429) return 'RATE_LIMITED';
    if (statusCode >= 500) return 'SERVER_ERROR';
    return 'CLIENT_ERROR';
}
```

Ayrıca login route'unda başarısız login denemelerini açıkça loglamak için:

```typescript
// auth.ts login endpoint'inde, parola hatası durumunda:
await prisma.errorTrackingLog.create({
    data: {
        type: 'LOGIN_FAILED',
        severity: 'warning',
        message: 'Invalid credentials',
        endpoint: '/api/auth/login',
        method: 'POST',
        statusCode: 401,
        companyId: req.tenantId,
        ipAddress: req.ip,
        userAgent: req.headers['user-agent'],
        metadata: { attemptedEmail: email, reason: 'INVALID_PASSWORD' }
    }
});
```

---

### FAZA 3: Backend — Şef Mühendis & Delegasyon

#### 3.3.1 Personnel Route Değişiklikleri

**Dosya:** `backend/src/routes/personnel.ts`

Mevcut durum: Tüm personel endpoint'leri `authorize(UserRole.SYSTEM_ADMIN)` ile korunuyor.

**Yeni yaklaşım:** SYSTEM_ADMIN OR (PERSONNEL with canManagePersonnel rank)

```typescript
// Yeni middleware: canManagePersonnelMiddleware
export const canManagePersonnelMiddleware = (
    req: Request, res: Response, next: NextFunction
): void => {
    if (!req.user) {
        res.status(401).json({ success: false, error: 'Not authenticated' });
        return;
    }

    // SYSTEM_ADMIN her zaman geçer
    if (req.user.role === UserRole.SYSTEM_ADMIN) {
        next();
        return;
    }

    // PERSONNEL — rank kontrolü
    if (req.user.role === UserRole.PERSONNEL && req.user.rank?.canManagePersonnel) {
        next();
        return;
    }

    res.status(403).json({ success: false, error: 'Insufficient permissions' });
};
```

**Hiyerarşik Kontrol Helper:**

```typescript
// Hedef kullanıcının rank level'ı, yöneticinin maxManageableLevel'ından
// büyük veya eşit olmalı (büyük level = düşük yetki)
function canManageTargetUser(
    manager: { role: UserRole; rank?: { level: number; maxManageableLevel?: number | null } },
    targetRankLevel: number
): boolean {
    // SYSTEM_ADMIN herkesi yönetebilir
    if (manager.role === UserRole.SYSTEM_ADMIN) return true;

    // PERSONNEL — rank bazlı kontrol
    if (!manager.rank?.maxManageableLevel) return false;

    // Hedefin level'ı, yöneticinin max manageable level'ından küçük veya eşit olmalı
    // VE hedefin level'ı yöneticinin kendi level'ından büyük olmalı (altında olmalı)
    return targetRankLevel <= manager.rank.maxManageableLevel
        && targetRankLevel > manager.rank.level;
}
```

**Endpoint Değişiklikleri:**

| Endpoint | Mevcut Guard | Yeni Guard | Ek Kontrol |
|----------|-------------|-----------|-----------|
| `GET /personnel` | SYSTEM_ADMIN | canManagePersonnel | Şef Müh. sadece kendi yönetim seviyesindeki personeli görür |
| `GET /personnel/:id` | SYSTEM_ADMIN | canManagePersonnel | Hedef rank level kontrolü |
| `POST /personnel` | SYSTEM_ADMIN | canManagePersonnel | Oluşturulan rank, yöneticinin maxManageableLevel'ı içinde olmalı |
| `PUT /personnel/:id` | SYSTEM_ADMIN | canManagePersonnel | Hedef rank level kontrolü + yetki kaskad kuralı |
| `DELETE /personnel/:id` | SYSTEM_ADMIN | canManagePersonnel | Hedef rank level kontrolü |
| `POST /personnel/:id/reset-password` | SYSTEM_ADMIN | canManagePersonnel | Hedef rank level kontrolü |

#### 3.3.2 Rank Route Değişiklikleri

**Dosya:** `backend/src/routes/ranks.ts`

```typescript
// POST /ranks — Yeni rank oluşturma
// Mevcut: authorize(UserRole.SYSTEM_ADMIN)
// Yeni: SYSTEM_ADMIN veya canCreateRanks yetkili rank

// Ek validasyon:
// Şef Mühendis yeni rank oluşturursa:
//   - Rank level kendi level'ından büyük olmalı (altında)
//   - Verilen permissions, kendisinin sahip olduğu permissions'ın alt kümesi olmalı
//   - canApprove: true veremez (sadece SYSTEM_ADMIN verebilir) — OPSIYONEL

// PUT /ranks/:id — Rank güncelleme
// Aynı kaskad kuralları geçerli
```

#### 3.3.3 Yetki Atama Kaskad Validasyonu

**Dosya:** `backend/src/utils/permissionCascade.ts` (YENİ)

```typescript
export function validatePermissionCascade(
    managerPermissions: string[],
    targetPermissions: string[],
    managerRole: UserRole
): { valid: boolean; invalidPermissions: string[] } {
    // SYSTEM_ADMIN her yetkiyi verebilir
    if (managerRole === UserRole.SYSTEM_ADMIN) {
        return { valid: true, invalidPermissions: [] };
    }

    // PERSONNEL — sadece kendi sahip olduğu yetkileri verebilir
    const invalidPermissions = targetPermissions.filter(
        p => !managerPermissions.includes(p)
    );

    return {
        valid: invalidPermissions.length === 0,
        invalidPermissions
    };
}

export function validateRankLevelCascade(
    managerLevel: number,
    managerMaxManageable: number | null,
    targetLevel: number
): boolean {
    if (managerMaxManageable === null) return false;
    return targetLevel > managerLevel && targetLevel <= managerMaxManageable;
}
```

---

### FAZA 4: Frontend Değişiklikleri

#### 3.4.1 Auth Store Güncellemesi

**Dosya:** `frontend/src/store/authStore.ts`

```typescript
// RankInfo interface'ine yeni alanlar:
interface RankInfo {
    id: string;
    name: string;
    level: number;
    canApprove: boolean;
    department?: string;
    permissions?: string[];
    // ─── YENİ ───
    canManagePersonnel?: boolean;
    maxManageableLevel?: number | null;
    canAssignPermissions?: boolean;
    canCreateRanks?: boolean;
}

// Yeni helper fonksiyonlar:
export const canManagePersonnel = (user: User | null): boolean => {
    if (!user) return false;
    if (user.role === 'SYSTEM_ADMIN') return true;
    if (user.rank?.canManagePersonnel) return true;
    return false;
};

export const canManageRank = (user: User | null, targetLevel: number): boolean => {
    if (!user) return false;
    if (user.role === 'SYSTEM_ADMIN') return true;
    if (!user.rank) return false;
    return targetLevel > user.rank.level
        && user.rank.maxManageableLevel !== null
        && user.rank.maxManageableLevel !== undefined
        && targetLevel <= user.rank.maxManageableLevel;
};
```

#### 3.4.2 Route Guard Güncellemesi

**Dosya:** `frontend/src/App.tsx`

```typescript
// Mevcut AdminRoute → Personel sayfası için PersonnelManagerRoute eklenmeli
function PersonnelManagerRoute({ children }) {
    const user = useAuthStore(state => state.user);
    if (!canManagePersonnel(user)) return <Navigate to="/" />;
    return children;
}
```

#### 3.4.3 Personnel Sayfası UI Güncellemesi

Şef Mühendis personel sayfasını gördüğünde:
- Sadece kendi yönetim seviyesindeki personeli görmeli
- Rank atarken sadece kendi altındaki rank'ları seçebilmeli
- Permission atarken sadece kendi sahip olduğu permission'ları verebilmeli
- "Yeni Personel Oluştur" butonu sadece `canManagePersonnel` ise görünmeli

#### 3.4.4 God Frontend (Admin Panel)

Mevcut admin panel'e yeni sekmeler:

| Sekme | İçerik |
|-------|--------|
| **Error Dashboard** | Şirket bazlı hata grafikleri, real-time stream, filtreler |
| **Session Monitor** | Aktif oturumlar, şirket bazlı online kullanıcı sayısı |
| **Impersonate** | Şirket seç → Kullanıcı seç → Shadow session başlat |
| **Activity Feed** | Tüm şirketlerdeki son aktiviteler (aggregate) |

---

### FAZA 5: Seed Data Güncellemesi

**Dosya:** `backend/prisma/seed.ts`

```typescript
// Chief Engineer rank'ına yeni alanlar:
{
    name: 'Chief Engineer',
    level: 1,
    canApprove: true,
    department: 'TECHNICAL',
    canManagePersonnel: true,       // ← YENİ
    maxManageableLevel: 5,          // ← YENİ (level 2-5 arası yönetebilir)
    canAssignPermissions: true,     // ← YENİ
    canCreateRanks: false,          // ← Şirket admini belirler
    permissions: [
        'MAINTENANCE_VIEW', 'MAINTENANCE_CREATE', 'MAINTENANCE_APPROVE',
        'WORK_ORDER_VIEW', 'WORK_ORDER_CREATE', 'WORK_ORDER_MANAGE',
        'INVENTORY_VIEW', 'INVENTORY_MANAGE', 'DOCUMENT_MANAGE',
        'PERSONNEL_VIEW', 'PERSONNEL_CREATE', 'PERSONNEL_UPDATE',  // ← YENİ
        'RANK_VIEW',                                                 // ← YENİ
    ]
}

// 2nd Engineer:
{
    name: '2nd Engineer',
    level: 2,
    canApprove: false,
    canManagePersonnel: false,
    maxManageableLevel: null,
    canAssignPermissions: false,
    canCreateRanks: false,
    permissions: [
        'MAINTENANCE_VIEW', 'MAINTENANCE_CREATE',
        'WORK_ORDER_VIEW', 'WORK_ORDER_CREATE', 'INVENTORY_VIEW',
        'PERSONNEL_VIEW',  // ← Listeyi görebilir ama yönetemez
    ]
}
```

---

## 4. DEĞİŞİKLİK MATRİSİ

### 4.1 Değişecek Dosyalar

| # | Dosya | Değişiklik Türü | Faz |
|---|-------|----------------|-----|
| 1 | `backend/prisma/schema.prisma` | Rank modeline 4 alan + 2 yeni tablo | Faz 1 |
| 2 | `shared/types/index.ts` | PERMISSIONS'a ~11 yeni izin + Rank interface güncelleme | Faz 1 |
| 3 | `backend/src/routes/admin.ts` | Impersonation geliştirme + God dashboard endpoint'leri | Faz 2 |
| 4 | `backend/src/middleware/auth.ts` | God session tespiti + Request type genişletme | Faz 2 |
| 5 | `backend/src/middleware/errorTracker.ts` | YENİ DOSYA — Hata izleme middleware | Faz 2 |
| 6 | `backend/src/routes/personnel.ts` | Guard değişikliği + hiyerarşik kontrol | Faz 3 |
| 7 | `backend/src/routes/ranks.ts` | Guard değişikliği + kaskad validasyon | Faz 3 |
| 8 | `backend/src/utils/permissionCascade.ts` | YENİ DOSYA — Kaskad kuralları | Faz 3 |
| 9 | `frontend/src/store/authStore.ts` | RankInfo güncelleme + yeni helper'lar | Faz 4 |
| 10 | `frontend/src/App.tsx` | PersonnelManagerRoute guard eklenmesi | Faz 4 |
| 11 | `frontend/src/pages/PersonnelPage.tsx` | Hiyerarşik filtreleme UI | Faz 4 |
| 12 | `backend/prisma/seed.ts` | Rank default'larına yeni alanlar | Faz 5 |
| 13 | `backend/src/config/tenantPrisma.ts` | GodAuditLog + ErrorTrackingLog tenant scope dışı tutma | Faz 1 |
| 14 | `backend/src/routes/auth.ts` | Login hata loglaması ErrorTrackingLog'a | Faz 2 |

### 4.2 Yeni Dosyalar

| # | Dosya | Açıklama | Faz |
|---|-------|---------|-----|
| 1 | `backend/src/middleware/errorTracker.ts` | API hata yakalama ve loglama | Faz 2 |
| 2 | `backend/src/utils/permissionCascade.ts` | Yetki kaskad validasyon helper'ları | Faz 3 |
| 3 | `backend/src/routes/godDashboard.ts` | God-only dashboard API endpoint'leri (opsiyonel ayrı dosya) | Faz 2 |

### 4.3 Dokunulmayacak Dosyalar (CLAUDE.md'ye Uygun)

- `docker-compose.yml` / `Dockerfile` / `Caddyfile`
- `backend/src/middleware/tenantResolver.ts` (sadece auth.ts içindeki kısım değişecek)
- `vitest.config.ts` / test helpers
- `backend/src/config/tenantPrisma.ts` — minimal değişiklik (yeni tabloları scope dışı tutma)

---

## 5. MIGRATION STRATEJİSİ

### 5.1 Prisma Migration

```bash
# Adım 1: Migration oluştur
npx prisma migrate dev --name add_role_hierarchy_and_god_tracking

# Bu migration şunları yapacak:
# - Rank tablosuna 4 yeni kolon (canManagePersonnel, maxManageableLevel, canAssignPermissions, canCreateRanks)
# - GodAuditLog tablosu oluşturma
# - ErrorTrackingLog tablosu oluşturma
# - AdminUser'a godAuditLogs relation

# Adım 2: Mevcut rank'ları güncelle (seed veya migration data)
# Chief Engineer → canManagePersonnel: true, maxManageableLevel: 5
# Diğer rank'lar → canManagePersonnel: false, maxManageableLevel: null
```

### 5.2 Geriye Uyumluluk

- Mevcut `UserRole` enum'u DEĞİŞMİYOR (SYSTEM_ADMIN, PERSONNEL)
- Mevcut `AdminRole` enum'u DEĞİŞMİYOR (PLATFORM_ADMIN, PLATFORM_SUPPORT)
- Yeni rank alanları `default: false` / `default: null` olduğundan mevcut veriler bozulmaz
- Mevcut middleware'ler geriye uyumlu kalacak (yeni kontroller "opt-in" mantığında)

---

## 6. GÜVENLİK KONTROL LİSTESİ

| # | Kontrol | Detay |
|---|---------|-------|
| 1 | God session şirket audit log'unda görünmemeli | `isGodSession` flag kontrolü |
| 2 | Impersonation token süresi sınırlı (2 saat) | JWT expiresIn |
| 3 | God impersonation sadece PLATFORM_ADMIN rolüne açık | authenticateAdmin middleware |
| 4 | Yetki kaskad kuralı — kimse kendi yetkisini aşamaz | permissionCascade validasyonu |
| 5 | Rank level kaskad — kimse kendi seviyesindekini yönetemez | validateRankLevelCascade |
| 6 | Şef Müh. SYSTEM_ADMIN'i yönetemez | role check (SYSTEM_ADMIN bypass) |
| 7 | Tenant izolasyonu bozulmamalı | tenantPrisma extensions değişmiyor |
| 8 | God dashboard endpoint'leri authenticateAdmin ile korunmalı | Middleware chain |
| 9 | ErrorTrackingLog tenant scope dışında | Global prisma ile erişim |
| 10 | Frontend'de God indicator gösterilmemeli | Shadow session'da UI farkı yok |

---

## 7. UYGULAMA AGENT'LARI

| Faz | Agent | Görev |
|-----|-------|-------|
| Faz 1 | **A2 (neryth_fixer)** | Schema değişiklikleri, migration, type güncellemeleri |
| Faz 2 | **A2 (neryth_fixer)** | God mekanizması, error tracking middleware, dashboard API |
| Faz 2 | **A3 (neryth_cybersec)** | God session güvenlik review, impersonation token güvenliği |
| Faz 3 | **A2 (neryth_fixer)** | Personnel/ranks route güncellemeleri, kaskad validasyon |
| Faz 4 | **A6 (neryth)** | Frontend UI güncellemeleri, yeni guard bileşenleri |
| Her Faz Sonrası | **A4 (fixer_control)** | 10-adımlı code review |
| Son | **A5 (neryht_tester)** | Production readiness kontrolü |

---

## 8. TEST PLANI

### 8.1 Unit Testler

```
□ permissionCascade.ts — validatePermissionCascade()
  - SYSTEM_ADMIN her yetkiyi verebilir
  - PERSONNEL sadece kendi yetkilerini verebilir
  - Boş permission dizisi geçerli

□ permissionCascade.ts — validateRankLevelCascade()
  - Manager level 1, target level 3, maxManageable 5 → true
  - Manager level 1, target level 1, maxManageable 5 → false (kendi seviyesi)
  - Manager level 2, target level 1, maxManageable 5 → false (üst seviye)

□ errorTracker.ts — categorizeError()
  - 401 → AUTH_FAILED
  - 403 → PERMISSION_DENIED
  - 500 → SERVER_ERROR
```

### 8.2 Integration Testler

```
□ God impersonation flow
  - Admin login → impersonate → shadow session aktif
  - Shadow session sırasında ActivityLog'a yazılmıyor
  - GodAuditLog'a yazılıyor
  - Token süresi dolunca erişim engelleniyor

□ Şef Mühendis personel yönetimi
  - Chief Engineer CRUD yapabiliyor (kendi altındakiler)
  - Chief Engineer kendi seviyesindekini yönetemiyor
  - Chief Engineer SYSTEM_ADMIN'i yönetemiyor
  - Yetki kaskad kuralı çalışıyor

□ Error tracking
  - Başarısız login ErrorTrackingLog'a yazılıyor
  - 500 hataları loglanıyor
  - God session hataları loglanmıyor
```

### 8.3 E2E Senaryolar

```
□ Senaryo 1: God Login → Şirket İzleme → Impersonation → Shadow CRUD
□ Senaryo 2: Şirket Admin → Şef Mühendis ata → Şef Müh. personel oluştur
□ Senaryo 3: Şef Müh. → Kendi yetkisini aşan permission atamaya çalış → 403
□ Senaryo 4: God → Error Dashboard → Belirli şirketin hata detayları
□ Senaryo 5: Şirket Admin → Audit log kontrol → God session izi YOK
```

---

## 9. UYGULAMA SIRASI

```
Faz 1: Schema & Types (Temel)
  ├── 1.1 schema.prisma değişiklikleri
  ├── 1.2 prisma migrate dev
  ├── 1.3 shared/types/index.ts güncelleme
  └── 1.4 tenantPrisma.ts — yeni tabloları scope dışı tutma
  → GATE: /fixer-control-review

Faz 2: God Mekanizması (Backend)
  ├── 2.1 auth.ts — isGodSession tespiti
  ├── 2.2 errorTracker.ts — yeni middleware
  ├── 2.3 admin.ts — impersonation geliştirme
  ├── 2.4 admin.ts veya godDashboard.ts — God dashboard API'leri
  └── 2.5 auth.ts (login route) — error tracking entegrasyonu
  → GATE: /fixer-control-review + /security-final-audit (A3)

Faz 3: Delegasyon Mekanizması (Backend)
  ├── 3.1 permissionCascade.ts — yeni util
  ├── 3.2 auth.ts — canManagePersonnelMiddleware
  ├── 3.3 personnel.ts — guard güncellemeleri
  ├── 3.4 ranks.ts — guard güncellemeleri
  └── 3.5 Birim testleri
  → GATE: /fixer-control-review

Faz 4: Frontend Güncellemeleri
  ├── 4.1 authStore.ts — yeni helper'lar
  ├── 4.2 App.tsx — PersonnelManagerRoute
  ├── 4.3 PersonnelPage.tsx — hiyerarşik filtreleme
  └── 4.4 God admin panel sekmeleri (opsiyonel — öncelik düşük)
  → GATE: /fixer-control-review

Faz 5: Seed & Test
  ├── 5.1 seed.ts güncelleme
  ├── 5.2 Integration testler
  └── 5.3 E2E testler
  → GATE: /fixer-control-final + /ship-decision
```

---

## 10. RİSK DEĞERLENDİRMESİ

| Risk | Olasılık | Etki | Mitigasyon |
|------|---------|------|-----------|
| Tenant izolasyonu bozulması | Düşük | Kritik | GodAuditLog ve ErrorTrackingLog tenant scope dışı, tenantPrisma değişmiyor |
| Yetki privilege escalation | Orta | Yüksek | Kaskad validasyonunda her zaman sunucu tarafında kontrol, frontend sadece UI |
| Impersonation token sızması | Düşük | Yüksek | 2 saat süre limiti, GodAuditLog izleme, token rotation |
| Migration veri kaybı | Çok düşük | Yüksek | Tüm yeni alanlar nullable/default, mevcut veri etkilenmiyor |
| Frontend cache tutarsızlığı | Orta | Düşük | Auth store'da yeni alanlar optional, geriye uyumlu |
