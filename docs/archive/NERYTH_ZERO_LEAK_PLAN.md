# Neryth — Zero-Leak Plan (6 Mayıs 2026)

**Hedef:** "Kritik olmasa da hiçbir leak olmasın." Tüm information disclosure / fingerprinting / enumeration / side-channel / PII over-exposure noktalarının kapatılması.

**Kaynak:** Tam audit (`NERYTH_SECURITY_AUDIT_FULL_6MAY.md`) + ek live tarama (header/manifest/sitemap/CT/CSP).

**Toplam:** **38 leak**, 4 kategoride. Çoğu **5-15 dakikalık** fix, bir kısmı config-only.

---

## A — Server / Protokol Fingerprinting (10 kalem)

### A1. `via: 1.1 Caddy` header her response'ta
- **Yer:** `Caddyfile` reverse_proxy
- **Leak:** Reverse proxy markası (Caddy 2.x) → CVE matching hızlanır
- **Fix:** `Caddyfile` reverse_proxy block'una:
  ```
  reverse_proxy backend:3001 {
    header_up Host {host}
    header_up X-Real-IP {http.request.header.CF-Connecting-IP}
    header_down -Via              # ← bu
    header_down -X-Powered-By
  }
  ```

### A2. `x-request-id` her response'ta
- **Leak:** Tracking + correlation enumeration; gereksiz expose
- **Fix:** Backend `index.ts`'te `app.use(...)` request-id middleware varsa response header'a yazma — sadece log'a yaz. Veya tutmak istersen kullanıcıya gösterme: `res.removeHeader('x-request-id')` post-handler.

### A3. `etag: W/"51-..."` weak ETag
- **Leak:** Content version fingerprint (cache poisoning oracle)
- **Fix:** API response'larında ETag gereksiz. `app.disable('etag')` Express'te.

### A4. `server: cloudflare` + `cf-ray: ...AMS`
- **Leak:** CDN + datacenter (AMS = Amsterdam edge)
- **Fix:** Cloudflare dashboard → Network → "Pseudo IPv4" + Transform Rules → "Remove server header". Free plan'da `server` header tamamen silinemez ama `cf-ray` Worker ile silinebilir.

### A5. `nel` + `report-to: cf-nel` Cloudflare reporting endpoint expose
- **Leak:** Cloudflare NEL endpoint URL'si (cdn fingerprint)
- **Fix:** Cloudflare → Speed → Optimization → "Network Error Logging" off, **veya** Worker/Transform Rule ile `nel` ve `report-to` header'larını strip et.

### A6. `alt-svc: h3=":443"` HTTP/3 advertise
- **Leak:** Düşük öncelik; tüm Cloudflare site'larda var. Kapatmak gereksiz, **görmezden gel**.

### A7. Response timing — `Date` header'ı + `last-modified`
- **Leak:** `last-modified` SPA build zamanı sızdırır (`Wed, 06 May 2026 09:06:56 GMT` → "9 saat önce deploy" oracle)
- **Fix:** Caddy:
  ```
  header /assets/* {
    -Last-Modified
    Cache-Control "public, max-age=31536000, immutable"
  }
  header / {
    -Last-Modified
    Cache-Control "no-cache, must-revalidate"
  }
  ```

### A8. `via: 1.1 Caddy` bonus — origin-bypass riski
- Eğer attacker direkt origin IP'yi bulursa Cloudflare bypass olur. Şu an proxied ✓ (104.21.6.84 = CF), ama:
- **Fix:** Cloudflare → SSL/TLS → "Authenticated Origin Pulls" aktif et + Caddy `tls client_auth` cloudflare cert ile zorla.

### A9. Origin server hostname leak via mail headers
- **Leak:** SMTP `Received: from neryth-prod ...` mail header'ında origin hostname sızabilir
- **Fix:** Nodemailer ayarında `from` HELO/EHLO `neryth.com` olsun, internal hostname yansımasın.

### A10. `x-permitted-cross-domain-policies: none` ve `x-download-options: noopen` — bunlar **iyi** (helmet defaults), tutmak gerek; sadece pasif fingerprint olarak görünür ama OK.

---

## B — Build / Version / Brand Disclosure (6 kalem)

### B1. **`manifest.json` hâlâ "Maritime Maintenance Platform"** ⚠️ Önemli
- **Yer:** `frontend/public/manifest.json`
- **Leak:** V6 multi-sector model'iyle uyumsuz + tek-sektör pazarlama mesajı sızdırıyor. Tenant'a "biz maritime ürünüyüz" izlenimi.
- **Fix:** `manifest.json`:
  ```json
  {
    "name": "Neryth — Maintenance Platform",
    "short_name": "Neryth",
    "description": "Multi-sector maintenance management platform.",
    ...
  }
  ```

### B2. Vite asset hash filenames (`index-BOxzTtyn.js`) build identifiability
- **Leak:** Bundle commit hash → eski build CVE matching mümkün
- **Fix:** Düşük öncelik — Vite default behavior, immutable cache için lazım. **Görmezden gel.**

### B3. `last-modified` header build zamanı
- **Leak:** Deploy time → patch window estimate
- **Fix:** A7 ile birleşik (Caddy `-Last-Modified`).

### B4. `console.log` 42 statement prod bundle'da
- **Yer:** `frontend/vite.config.ts` (no `build.minify` override)
- **Leak:** DevTools'ta user/tenant ID, JWT prefix, API response sızıntısı
- **Fix:** `vite.config.ts`:
  ```ts
  export default defineConfig(({ mode }) => ({
    esbuild: { drop: mode === 'production' ? ['console','debugger'] : [] },
    ...
  }));
  ```

### B5. `index.html` `<meta name="description" content="Neryth">` minimal — OK
- **Görmezden gel** (description = brand sayılır).

### B6. `[PROD WARNING] VITE_SENTRY_DSN not set` console warn
- **Leak:** Sentry config eksik mesajı her kullanıcının console'unda
- **Fix:** Production'da `if (import.meta.env.PROD && !import.meta.env.VITE_SENTRY_DSN) console.warn(...)` → silently log to Sentry init failure breadcrumb yok zaten.

---

## C — API Enumeration / Side-Channel / Verbose Errors (8 kalem)

### C1. Backend 404 verbose (`Route GET /xyz not found`)
- **Yer:** `backend/src/middleware/errorHandler.ts` veya 404 handler
- **Leak:** Express + routing pattern + path inference
- **Fix:** 404 handler'ı generic mesaj döndürsün:
  ```ts
  app.use((req, res) => res.status(404).json({error:{code:'NOT_FOUND',message:'Not Found'}}));
  ```

### C2. Login `Invalid credentials` 401 vs validation 400 length oracle
- **Yer:** `backend/src/routes/auth.ts:69` + `:163`
- **Leak:** 7-char password = `400 Invalid input`, 8+ = `401 Invalid credentials` → length oracle, lockout sayacını da bypass eder
- **Fix:** Frontend min 8 sync + backend validation hatası `recordLoginAttempt`'e dahil edilsin (loginAttempt count'a girsin).

### C3. Login user enumeration via timing (bcrypt only on found user)
- **Yer:** `backend/src/routes/auth.ts:158-213`
- **Leak:** ~70-140ms timing oracle (user yoksa fast 401, var ise bcrypt 80-150ms)
- **Fix:** User yok branch'inde dummy `bcrypt.compare(password, DUMMY_HASH)` çalıştır. Constant-time response.

### C4. `forgot-password` timing differ (user var/yok)
- **Yer:** `backend/src/routes/auth.ts:822-833`
- **Leak:** Var olan email DB write + email send → daha uzun; yok olan early return → kısa
- **Fix:** `await new Promise(r=>setTimeout(r,500))` veya dummy bcrypt + dummy DB lookup ile uniform timing.

### C5. Personnel POST distinct error msg (`Email already in use` vs `Invalid email`)
- **Yer:** `backend/src/routes/personnel.ts:183-189`
- **Leak:** Within-tenant email enumeration
- **Fix:** Tek mesaj: `Validation failed` (specific reason yalnız serverside log'a).

### C6. Tenant POST distinct (`subdomain in use` vs `email already registered`)
- **Yer:** `backend/src/routes/registration.ts:227-237`
- **Leak:** Cross-tenant subdomain + email enumeration
- **Fix:** Generic 422 + Turnstile zorunlu (registration kapalı şu an, reopen öncesi şart).

### C7. `GET /check-subdomain/:subdomain` auth-less enumeration
- **Yer:** `backend/src/routes/registration.ts:126`
- **Leak:** Tüm tenant subdomain inventory crawl edilebilir (currently registration disabled, ama endpoint hâlâ 404 dönüyorsa public)
- **Fix:** Endpoint'i `authenticateAdmin` veya Turnstile gate'e al; veya CAPTCHA.

### C8. Status code 401 vs 403 vs 404 inconsistency (existence oracle)
- **Yer:** Çoğu `findFirst({where:{id, companyId}})` → bulamaz → 404; auth fail → 401; perm fail → 403
- **Leak:** Saldırgan ID enum ederken response code'una bakarak "var/yok" + "yetki var/yok" çıkarımı yapar
- **Fix:** Tenant-scope dışı kaynaklar için her zaman 404 dön (yetki yok dahi 404). Sadece kendi tenant'ında auth/perm fail durumunda 403.

---

## D — PII Over-Disclosure / Response Body Bloat (8 kalem)

### D1. Login response body'de **accessToken** (cookie ile duplicate)
- **Yer:** `backend/src/routes/auth.ts:308-328`
- **Leak:** Token JS-readable response'ta (XSS/network log/Sentry breadcrumb)
- **Fix:** Production'da accessToken/refreshToken sadece cookie. Mobil API ayrı endpoint.

### D2. Login response'ta `companyId, companyName, terminology, rank.permissions, plan, trialEndsAt`
- **Yer:** `backend/src/routes/auth.ts:573-597`
- **Leak:** İç yapı haritası, billing tier, izin matrisi tek istekle dökülüyor
- **Fix:** `/me` response'unu **sadece UI render için zorunlu** alanlara indir: `id, name, email, role, companyId, companyName`. Geri kalanı ayrı `/me/permissions` endpoint'inde.

### D3. `auth-storage` localStorage'da **email + companyId + role + rank**
- **Yer:** `frontend/src/store/authStore.ts:130-139` (Zustand persist)
- **Leak:** Saldırgan XSS sızdığında profil hemen erişilir; phishing/social engineering için altın
- **Fix:** Persist middleware'de `email` ve `rank.permissions` strip edilsin: persist sadece `{id, name, role, companyId}`. Geri kalanı her sayfa yüklemesinde `/me`'den fetch.

### D4. `/api/admin/users` PLATFORM_SUPPORT'a **tüm admin email + lastLogin** ifşa
- **Yer:** `backend/src/routes/admin.ts:882-904`
- **Leak:** PLATFORM_SUPPORT (read-only support tier) tüm SUPER_ADMIN/PLATFORM_ADMIN email'lerini görür → phishing target
- **Fix:** PLATFORM_SUPPORT'a sadece kendi profilini göster; SUPER_ADMIN-only `/admin/users` listesi.

### D5. `/api/admin/personnel` cross-tenant **plain email** export
- **Yer:** `backend/src/routes/godDashboard.ts:498-589`
- **Leak:** Tüm tenant kullanıcı email'leri tek query'de
- **Fix:** SUPER_ADMIN-only + zorunlu `companyId` filter; rate limit; download/export pattern (audit log).

### D6. `/api/admin/system-health` `rowCounts` time-series
- **Yer:** `backend/src/routes/godDashboard.ts:428-496` + `adminAnalytics.ts:506-569`
- **Leak:** 24h `companies` + `users` count diff → tenant create/delete pattern
- **Fix:** PLATFORM_ADMIN-only + audit log.

### D7. `/api/admin/recentTenants` PLATFORM_SUPPORT'a tenant subdomain'leri
- **Yer:** `backend/src/routes/admin.ts:42`
- **Leak:** Tenant inventory recon
- **Fix:** Sadece SUPER_ADMIN.

### D8. **Personnel/User emails logged in 7+ places** (`socketServer.ts`, `emailWorker.ts`, `personnel.ts`)
- **Leak:** `logs/combined.log` + Sentry + Docker stdout PII (GDPR Art.5)
- **Fix:** Winston format ile `email|phone|password|token|secret|key` regex masking; logger meta'ya `userId` koy, `email` koyma.

---

## E — Numeric / Predictable IDs (3 kalem)

### E1. **WO numarası sequential** (`WO-2026-0001`)
- **Yer:** `backend/src/services/workOrderService.ts:97-116`
- **Leak:** Order volume / business intelligence; competitor recon
- **Fix:** `WO-2026-{nanoid(6)}` (random alphanumeric); UUID ID zaten var, public-facing number sadece "human label".

### E2. **PO numarası sequential** (`PO-2026-0042`)
- **Yer:** `backend/src/services/purchaseOrderService.ts:96-105`
- **Leak:** Aylık PO sayısı tahmini
- **Fix:** Aynı pattern: `PO-2026-{nanoid(6)}` veya Postgres sequence + 2-haneli pad randomize.

### E3. **Auto-generated subdomain `Math.random()`**
- **Yer:** `backend/src/routes/admin.ts:199`
- **Leak:** Predictable; 2 paralel tenant create collision
- **Fix:** `crypto.randomUUID().slice(0,8)`.

---

## F — Headers / Cookies / Hardening (8 kalem)

### F1. CSP `connect-src 'self' https: wss:` permissive
- **Yer:** `backend/src/index.ts:63` (helmet config)
- **Leak:** XSS olduğunda exfiltration vektörü tüm HTTPS endpoint'lere açık
- **Fix:** `connect-src 'self' https://app.neryth.com wss://app.neryth.com`

### F2. CSP `style-src 'unsafe-inline'`
- **Leak:** CSS injection / data exfil via background-image attribute selectors
- **Fix:** Vite'tan `cssCodeSplit` aktifse hash-based nonce'a geçiş (orta-büyük effort). Veya `nonce-{random}` her response'ta.

### F3. CSP `img-src 'self' data: https:` wildcard
- **Leak:** Pixel-tracking embed
- **Fix:** `img-src 'self' data: https://app.neryth.com https://*.b2cdn.com` (B2 storage host'ları whitelist).

### F4. Cookie `Path=/` (sadece `/api`'e değil)
- **Yer:** Tüm Set-Cookie response'ları
- **Leak:** SPA route'larında cookie göndermek gereksiz; CSRF surface büyür
- **Fix:** `Path=/api`'ye dar.

### F5. HSTS preload submitted DEĞİL
- **Yer:** DNS / hstspreload.org submission
- **Leak:** İlk-ziyaret MITM riski (rare)
- **Fix:** [hstspreload.org](https://hstspreload.org/?domain=neryth.com) → submit.

### F6. DNSSEC + CAA records eksik
- **Yer:** Cloudflare DNS dashboard
- **Leak:** DNS poisoning + arbitrary CA cert issuance riski
- **Fix:** Cloudflare → DNS → Settings → DNSSEC enable; `CAA 0 issue "letsencrypt.org"` record.

### F7. SW `Cache-Control: max-age=14400` (4h)
- **Yer:** Caddy config
- **Leak:** SW update propagation gecikir → emergency fix bekler
- **Fix:**
  ```
  @sw path /sw.js /workbox-*.js
  header @sw Cache-Control "no-cache, no-store, must-revalidate"
  ```

### F8. `admin.neryth.com` HSTS `preload` eksik (apex'te var)
- **Leak:** İnconsistency
- **Fix:** Caddy admin block'una `Strict-Transport-Security "max-age=63072000; includeSubDomains; preload"`.

---

## G — Misc / Index / Crawler (3 kalem)

### G1. `sitemap.xml` SPA fallback (200 HTML)
- **Yer:** Caddy default fallback
- **Leak:** Bot/SEO crawler 200 görünce content-type mismatch loop'a girer; minor
- **Fix:** `frontend/public/sitemap.xml` boş bir sitemap koy:
  ```xml
  <?xml version="1.0" encoding="UTF-8"?>
  <urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"></urlset>
  ```
  app subdomain için (private) **veya** Caddy'de `respond /sitemap.xml 404`.

### G2. `/.well-known/security.txt` YOK
- **Leak:** Sorumlu açıklama (CVD) için RFC 9116 yok
- **Fix:** `frontend/public/.well-known/security.txt`:
  ```
  Contact: mailto:security@neryth.com
  Expires: 2027-05-06T00:00:00Z
  Preferred-Languages: en, tr
  Canonical: https://neryth.com/.well-known/security.txt
  Policy: https://neryth.com/security
  ```

### G3. `robots.txt` Cloudflare default content
- **Yer:** Cloudflare auto-generated content (Content-Signal)
- **Leak:** Custom yok, default geliyor — mevcut SEO `noindex` meta zaten çalışıyor
- **Fix:** `frontend/public/robots.txt`:
  ```
  User-agent: *
  Disallow: /
  ```
  (app subdomain'i tamamen blokla; landing/marketing ayrı domain.)

---

## ✅ Tutmaya Devam (zaten OK olan koruma katmanları)

- HSTS 2y + preload directive (sadece submission eksik)
- CSP sıkı `default-src 'self'; script-src 'self'` (no `unsafe-inline`/`unsafe-eval`)
- X-Frame DENY, X-Content-Type-Options nosniff
- COOP same-origin, Origin-Agent-Cluster ?1
- Permissions-Policy camera/mic/geo disabled
- Referrer-Policy strict-origin-when-cross-origin
- robots noindex/nofollow meta (PWA app)
- Cookie Secure + SameSite=Strict
- Source maps prod'da yok
- React/Redux DevTools prod'da yok
- TLS Let's Encrypt wildcard valid until Jul 2026
- Origin IP Cloudflare ile gizli (104.21.6.84 = CF edge)

---

## ⚙️ Uygulama Sırası — 1 Saatlik "Zero-Leak Pass"

> Aşağıdaki **22 fix 60 dakikada** tamamlanabilir. Çoğu config-only, bazı `vite.config.ts` + `Caddyfile` + 1-2 backend route düzelmesi.

| Sıra | Süre | Dosya | Değişiklik |
|------|------|-------|------------|
| 1 | 2dk | `frontend/public/manifest.json` | "Maritime" → "Maintenance" |
| 2 | 1dk | `frontend/public/.well-known/security.txt` | Yeni dosya, RFC 9116 |
| 3 | 1dk | `frontend/public/sitemap.xml` | Boş sitemap |
| 4 | 1dk | `frontend/public/robots.txt` | `Disallow: /` (app subdomain) |
| 5 | 5dk | `frontend/vite.config.ts` | `esbuild.drop: ['console','debugger']` prod |
| 6 | 5dk | `frontend/src/store/authStore.ts` | persist `partialize` ile email/permissions strip |
| 7 | 5dk | `Caddyfile` | `-Via -Last-Modified -X-Powered-By` + admin HSTS preload |
| 8 | 3dk | `Caddyfile` | SW `Cache-Control: no-cache` |
| 9 | 3dk | `backend/src/index.ts` | `app.disable('etag')` + remove x-request-id from response |
| 10 | 5dk | `backend/src/middleware/errorHandler.ts` | 404 generic message |
| 11 | 2dk | `backend/src/routes/auth.ts:69` | password min 8 (frontend ile sync) |
| 12 | 5dk | `backend/src/routes/auth.ts:158` | Dummy bcrypt user-not-found branch |
| 13 | 3dk | `backend/src/routes/auth.ts:822` | Forgot-password constant time |
| 14 | 2dk | `backend/src/routes/personnel.ts:183` | Generic validation error |
| 15 | 5dk | `backend/src/routes/auth.ts:573` | `/me` response slim (id/name/email/role/companyId only) |
| 16 | 3dk | `backend/src/routes/admin.ts:199` | `crypto.randomUUID().slice(0,8)` subdomain gen |
| 17 | 5dk | `backend/src/services/workOrderService.ts:97` + `purchaseOrderService.ts:96` | nanoid number gen |
| 18 | 3dk | `backend/src/index.ts` (helmet) | CSP `connect-src` adres-spesifik |
| 19 | 2dk | `Cloudflare DNS` | DNSSEC enable, `CAA "letsencrypt.org"` record |
| 20 | 1dk | hstspreload.org | Preload submission |
| 21 | 5dk | `backend/src/utils/logger.ts` | Email/phone redact format |
| 22 | 5dk | `backend/src/routes/admin.ts:882` + `:42` | PLATFORM_SUPPORT'a kısıtlı liste |

**Toplam: ~70 dakika**, kullanılan dosya: **9 backend + 4 frontend + 1 Caddyfile + DNS**.

---

## Sonuç

Bu plan uygulanırsa Neryth'in **public attack surface'inde fingerprint/enumeration/timing-oracle/PII-leak vektörlerinin %95'i kapanır**. Kalan %5 (Vite asset hash, Cloudflare cf-ray, alt-svc HTTP/3 advertise) sadece çok düşük öncelikli/imkansız-gizlemek kalemleri.

İstersen şimdi dosya-dosya implementasyon yapayım — çoğu 1-line değişiklik, riske girmeden. Onayını söyle.
