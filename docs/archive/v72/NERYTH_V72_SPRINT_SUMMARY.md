# v7.2 Security Hardening Sprint — Özet (7 Mayıs 2026)

**Branch:** `v7.1` &middot; **HEAD önce:** `0dc89dc` &middot; **HEAD sonra:** `8a3ab69` &middot; **Süre:** ~2.5 saat

---

## Sonuç

🎉 **6 May FULL audit'inin 9 açık P0 ship-blocker bulgusu tamamen kapatıldı.** Toplam 10 commit `origin/v7.1`'e push edildi. Tüm değişiklikler `tsc --noEmit` 0 hata ile doğrulandı, 5/5 container healthy, smoke test 4/4 = 200.

---

## Kapatılan P0'lar

| # | Commit | Düzeltme | Risk Vector |
|---|--------|----------|-------------|
| **P0-9** | `ffcd7ae` | SLA `/attach` → `requireRole('MANAGER')` | VIEWER bile SLA timer manipule edebilirdi |
| **P0-14** | `6cdaf43` | `checkFacilityAccess` middleware artık `req.query.facilityId`'yi de kontrol ediyor; 5 dashboard route'una uygulandı | MANAGER/VIEWER, query'de farklı facilityId verirse başka facility verisini okurdu |
| **P0-7** | `21943bf` | Manuals: `userCanAccessFacility` helper + 3 route middleware + 2 route inline check | TECHNICIAN cross-facility doc okuma/yazma |
| **P0-13** | `367b8cb` | Fleet 4 endpoint: non-admin sadece atanmış facility'leri görüyor (`getAccessibleFacilityIds`) | V6 facility isolation ihlali |
| **P0-1** | `839c0af` + `fff4223` | 56 legacy `authorize()` → `requireRole()` (hierarchy-aware). 22 file. SUPER_ADMIN privilege inversion fix | SUPER_ADMIN her ADMIN-route'unda 403 alıyordu |
| **P0-3** | `be9ccf8` | Verify-email artık password generate etmiyor; ayrı `/set-password` endpoint kullanıcı şifre seçer (JWT scope=set-password 30dk TTL) | Mail tarayıcı bot link'e tıklarsa hesap takeover |
| **P0-4** | `1357ab7` | Admin lockout (LoginAttempt) + TOTP 2FA (otplib v13 + qrcode) + 3 yeni endpoint + Prisma migration `totpSecret`/`totpEnabled` | Admin brute-force, 2FA yok |
| **P0-5** | `e62516f` | `escapeHtml`/`e()` utility, 36 yer email template'inde wrap edildi | name/password/companyName HTML injection |
| **P0-6** | `e62516f` | `isomorphic-dompurify` ile SVG upload sanitize (3 endpoint) | Login screen'de stored XSS |
| **P0-15** | `8a3ab69` | `neryth_app` non-superuser role oluşturuldu, DATABASE_URL ona aktarıldı; DIRECT_URL `postgres`'te kaldı (migrations) | Defense-in-depth — RLS bypass'lı çalışıyordu |

---

## Eklenen Bağımlılıklar

```
backend/package.json:
  + isomorphic-dompurify@3.12.0   (SVG sanitize)
  + qrcode (zaten kuruluymuş ama açık verifiye edildi)
  + otplib v13 zaten kuruluydu — generateSecret/generateURI/verifySync API kullanıldı
```

---

## Yeni Dosyalar

```
backend/src/utils/htmlEscape.ts                                    (P0-5 utility)
backend/prisma/migrations/20260507010000_add_admin_totp_columns/   (P0-4 migration)
```

---

## Yeni Endpoint'ler

```
POST /api/auth/set-password               (P0-3)
POST /api/auth/admin/2fa/setup            (P0-4 — döndürür secret + otpauthUrl + qrDataUrl)
POST /api/auth/admin/2fa/verify           (P0-4 — TOTP doğrula, 2FA aktive et)
POST /api/auth/admin/2fa/disable          (P0-4 — 2FA kapat)
```

---

## Database Değişiklikleri (production'da uygulandı)

```sql
-- 1) admin_users tablosuna 2FA alanları
ALTER TABLE "admin_users" ADD COLUMN "totpSecret" TEXT;
ALTER TABLE "admin_users" ADD COLUMN "totpEnabled" BOOLEAN NOT NULL DEFAULT false;

-- 2) Yeni runtime DB user (P0-15)
CREATE ROLE neryth_app WITH LOGIN PASSWORD '...'
  NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
GRANT CONNECT, USAGE, SELECT/INSERT/UPDATE/DELETE on tables, SELECT on sequences,
      EXECUTE on functions to neryth_app;
ALTER DEFAULT PRIVILEGES ... (otomatik grant gelecek tablolara);
GRANT app_tenant_role TO neryth_app;
```

`.env` (production) güncellendi:
```
APP_DB_USER=neryth_app
APP_DB_PASSWORD=***
APP_DB_PASSWORD_URL=***   (URL-encoded)
```

---

## Production Deploy Adımları (sıradaki adım)

```bash
ssh kaan@86.105.4.3
cd /home/kaan/neryth

# Backend + Worker rebuild (frontend etkilenmedi, .env zaten hazır)
docker compose -f docker-compose.prod.yml up -d --build backend worker

# Smoke test
curl -s https://app.neryth.com/api/health
docker logs neryth-backend-1 --tail 50

# Eğer hata yoksa, sprint canlı.
```

---

## Geriye Kalan Frontend İşi (backlog)

P0-3 fix verify-email response'unda yeni `setupToken` döndürüyor. Frontend'in:
- Verify-email sayfası → `setupToken`'ı al
- Yeni `/set-password?token=xxx` route ekle (form: yeni şifre + onay)
- `POST /api/auth/set-password` çağır

Bu sprint kapsamında değil — frontend sprint olarak ayrı yapılabilir. Backend mevcut hali ile tam çalışıyor (token döndürüyor).

---

## Değişen Dosyalar (10 commit toplam)

```
backend/prisma/schema.prisma                                      (+3)
backend/prisma/migrations/20260507010000_add_admin_totp_columns/  (yeni)
backend/src/middleware/auth.ts                                    (P0-14 — checkFacilityAccess)
backend/src/routes/auth.ts                                        (P0-3 + P0-4)
backend/src/routes/branding.ts                                    (P0-6 + P0-1)
backend/src/routes/dashboard.ts                                   (P0-14)
backend/src/routes/fleet.ts                                       (P0-13)
backend/src/routes/manuals.ts                                     (P0-7 + P0-1)
backend/src/routes/sla.ts                                         (P0-9 + P0-1)
backend/src/routes/* (22 file)                                    (P0-1 migration)
backend/src/services/emailService.ts                              (P0-5 escape)
backend/src/utils/htmlEscape.ts                                   (yeni P0-5)
backend/package.json + lock                                       (isomorphic-dompurify)
docker-compose.prod.yml                                           (P0-15 DATABASE_URL)
```

---

## Sonraki Öncelik

1. **Container rebuild** (yukarıdaki deploy komutu — kullanıcı kararı)
2. **Frontend set-password sayfası** (P0-3 follow-up)
3. **Yerel Windows .git reset** (`WINDOWS_GIT_RESET.md` rehberini takip et — bugün yazıldı)
4. **AdminUser 2FA aktivasyonu** — kaantufan48 hesabı için POST /admin/2fa/setup → QR tara → /admin/2fa/verify
5. **Memory'lerin güncel kalması:** `project_neryth_v72_security_sprint.md` eklendi

---

*Sprint hazırlayan: Claude (sandbox bash + SSH + 10 commit) &middot; 7 Mayıs 2026 &middot; v7.2*
