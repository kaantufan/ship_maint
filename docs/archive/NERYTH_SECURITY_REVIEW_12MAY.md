# Neryth Defensive Security Review — 12 Mayıs 2026

**Skill:** A3 (`neryth_cybersec`)
**Tip:** Defansif kod denetimi (read-only)
**Önceki referanslar:** 6 May Security Audit, 7 May v7.2 Security Sprint
**Kapsam:** backend/src/middleware/* + entry point + örnek route'lar (auth, tenant, webhook, ai, csrf, sanitize, urlValidator, errorHandler, config)
**Runtime kapsamı:** Sandbox kapalı olduğu için SSH-tarafı manuel checklist olarak son bölümde verildi

---

## 1. Executive Summary

V7.2 security sprint'in (7 May, 9 P0 kapatıldı) etkisi kodda net görünüyor. Defansif derinlik baseline'ı **production-ready seviyede**:

- Auth + Tenant + RBAC üçlemesi tutarlı, cross-validation aktif
- Helmet/HSTS/CSP/Permissions-Policy/CORS allowlist hepsi sırasında
- 4 katmanlı rate limit (general/auth/sensitive/refresh) + AI için per-user burst+daily ayrı
- CSRF double-submit + timing-safe compare
- Input sanitization (XSS strip, SQL pattern detect, NoSQL key block, prototype pollution)
- Webhook SSRF guard (DNS-resolved private IP block) + HMAC + tenant defence-in-depth
- Error contract: stack trace prod'da sızmıyor, 404 generic, requestId echo edilmiyor

**0 P0, 0 P1 bulgu (kod tarafı).** Toplam **8 P2 + 9 P3 hardening önerisi** aşağıda. Hiçbiri ship-blocker değil — beta hazır, sertleştirme post-launch yapılabilir.

Runtime tarafı (nginx header'lar, fail2ban, Docker secret yüzeyi, Postgres least-privilege) bu denetimde **doğrulanmadı**; bölüm 5'teki 12-komutluk checklist'i sen PC başına geçince koş, sonuçları paste edersen P1/P0 olup olmadığına bakarız.

---

## 2. Pozitif Bulgular (Çalışan Defense-in-Depth)

Bu liste **doğrulamak** için var — sertleştirme önerilerinin bir kısmı bu güçlü baseline'a dayanıyor.

| # | Kontrol | Konum | Not |
|---|---------|-------|-----|
| P-01 | helmet full config (CSP, HSTS 1y+preload+subdomains, frameguard deny, noSniff, referrerPolicy strict-origin-when-cross-origin) | `backend/src/index.ts:63-92` | Endüstri standardı + preload listesi için hazır |
| P-02 | Permissions-Policy: camera/microphone/geolocation/payment = () | `backend/src/index.ts:95-98` | XS-Leaks yüzeyini daraltıyor |
| P-03 | ETag disabled (anti weak-ETag oracle + timing fast-path) | `backend/src/index.ts:41` | Yorumda gerekçe yazılı, iyi mühendislik |
| P-04 | x-powered-by hidden | `backend/src/index.ts:44` | Fingerprint daraltma |
| P-05 | CF-Connecting-IP normalize → req.ip | `backend/src/index.ts:54-60` | Audit/login_attempts/alert mailde gerçek client IP |
| P-06 | CORS strict allowlist (env wildcard subdomain + DB-verified custom domains) + null origin block | `backend/src/index.ts:128-176` | TenantDomain.verified=true gerekiyor |
| P-07 | requestId server-side only, response header'a echo edilmiyor | `backend/src/index.ts:218-221` | Anti cross-domain fingerprint, yorumda gerekçe yazılı |
| P-08 | 4 katmanlı rate limit, per-tenant key generator | `backend/src/index.ts:101-262` | general 500/15m, auth 20/15m, sensitive 5/15m, refresh 60/15m — tenant izolasyonu var |
| P-09 | CSRF double-submit cookie + timing-safe equal | `backend/src/middleware/csrf.ts` | API-key Bearer pattern istisnası temiz |
| P-10 | JWT_SECRET boot validation (no default, min 16) | `backend/src/config/index.ts:65-77` | `validateConfig()` startup'ta throw'lar |
| P-11 | ALLOWED_ORIGINS=='*' prod'da throw | `backend/src/config/index.ts:89-93` | Yanlış config kayması engellendi |
| P-12 | JWT access 15m / refresh 7d + access revocation list (logout) | `backend/src/middleware/auth.ts:113-116` | BUG-5 fix referansı |
| P-13 | JWT type field (user/admin/impersonation) + cross-reject | `backend/src/middleware/auth.ts:121-130` | Admin token /api/users'a yutmuyor |
| P-14 | Tenant-Token cross-validation (req.tenantId vs user.companyId) | `backend/src/middleware/auth.ts:169-177` | God session bypass'ı `req.isGodSession` flag'ine bağlı, doğru |
| P-15 | User cache 60s TTL + 200-entry cap + active flag re-check | `backend/src/middleware/auth.ts:10-34, 161-167` | DB load azaltıyor, isActive guard var |
| P-16 | requireRole + hasPermission + canManagePersonnel ayrı middleware | `backend/src/middleware/auth.ts:254-338` | RBAC granular |
| P-17 | checkFacilityAccess + checkPartAccess (admin company filter + non-admin assignment lookup) | `backend/src/middleware/auth.ts:341-454` | V6 facility isolation invariant |
| P-18 | Tenant resolution: subdomain + customDomain + TenantDomain table (verified flag) + subscription/trial expiry | `backend/src/middleware/tenant.ts` | Suspended/expired tenant 403 + code |
| P-19 | Body limit 10MB + payload string 500KB + nesting depth 10 | `backend/src/index.ts:201` + `sanitize.ts:224-241` | DoS-via-payload daraltma |
| P-20 | sanitize: XSS pattern strip + angle-bracket encode + SQL pattern detect (logged+blocked) + NoSQL $-key block + path traversal + prototype pollution skip | `backend/src/middleware/sanitize.ts` | Layered, prisma'nın parameterized query'lerinin üstüne ek |
| P-21 | enforceJsonContentType (POST/PUT/PATCH) + multipart whitelist | `backend/src/middleware/sanitize.ts:204-218` | Content-type confusion daraltma |
| P-22 | Webhook routes: authenticate → requireRole ADMIN → planService.canUseFeature('apiAccess') zinciri | `backend/src/routes/webhooks.ts:26-44` | Triple gate |
| P-23 | Webhook URL SSRF guard: validatePublicUrl (private IP range block + DNS resolve + hostname allowlist) | `backend/src/utils/urlValidator.ts` | 127/10/0/169.254/172.16-31/192.168 + localhost/0.0.0.0/[::1] |
| P-24 | Webhook HMAC secret per-subscription (`crypto.randomBytes(32)`) + max 20 subs/company | `backend/src/routes/webhooks.ts:120, 113-116` | Per-tenant cap, secret shown only at creation |
| P-25 | Webhook update/delete: getTenantPrisma + findFirst defence-in-depth | `backend/src/routes/webhooks.ts:194-195, 259-260, 287-288` | Tenant extension üstüne ekstra company check |
| P-26 | errorHandler: HttpError quiet log, Prisma → 400, dev message non-prod only, Sentry capture, stack trace asla response'a girmiyor | `backend/src/middleware/errorHandler.ts` | Information disclosure daraltma |
| P-27 | notFoundHandler: generic 'Not Found', path/method echo yok | `backend/src/middleware/errorHandler.ts:156-169` | Routing-pattern oracle daraltma, yorumda gerekçe yazılı |
| P-28 | /api notFoundHandler SPA fallback'ten ÖNCE mount edilmiş | `backend/src/index.ts:308, 319` | P0-BUG-001 fix, /api hiç HTML dönmüyor |
| P-29 | AI chat: per-user (not per-IP) rate limit 5/min burst + 100/day cap, requireRole VIEWER alt sınır, chatbotType allowlist (HELP/MANUAL/MAINTENANCE), message 4000 char cap | `backend/src/routes/ai.ts:17-86` | Anti-abuse + bütçe kontrolü |
| P-30 | login_attempts cleanup 30dk'da bir, 1 saat üstü row'lar deleteMany | `backend/src/index.ts:378-390` | Lockout accumulation engelliyor |

---

## 3. P2 Hardening Önerileri (Recommended, Non-Blocking)

Hepsi defansif iyileştirme. Sıralama: blast-radius × effort.

### P2-01 — DNS rebinding TOCTOU (Webhook delivery)
**Konum:** `backend/src/utils/urlValidator.ts:77-86` + webhook delivery (`webhookService` — bu denetimde okumadım, doğrulanması gerekiyor)
**Gözlem:** `validatePublicUrl` create anında DNS resolve ediyor, sonra delivery anında ayrı bir DNS resolution yapılıyor (default fetch davranışı). Aradaki time-of-check / time-of-use boşluğunda DNS rebinding ile validation atlatılabilir.
**Öneri:** Validation anında IP'yi pin'le, delivery'de `fetch` yerine custom agent ile pin'lenmiş IP'ye Host header ile bağlan. Ya da delivery anında da `validatePublicUrl` tekrar koş ve aynı IP set'i geliyor mu doğrula.
**Sahip:** A3

### P2-02 — SSRF guard'da IPv6 eksik
**Konum:** `backend/src/utils/urlValidator.ts:78` (dns.resolve4 only)
**Gözlem:** Yalnız A record (IPv4) resolve ediliyor. AAAA record'lu hostname (örn. `localhost6.example.com → ::1`) atlatabilir.
**Öneri:** `dns.resolve6` paralel resolve, IPv6 private range check (`::1`, `fc00::/7` unique-local, `fe80::/10` link-local, `::ffff:0:0/96` IPv4-mapped).
**Sahip:** A3

### P2-03 — Webhook URL verification permissive default
**Konum:** `backend/src/routes/webhooks.ts:142-149`
**Gözlem:** Test POST 5sn timeout veya `!testResponse.ok` durumunda creation yine geçiyor (warning log). User reachability'i sonra çözmek isteyebilir ama bu da prod'da unreachable webhook'ları kolayca yaratmaya açıyor (fail counter zaten var ama defaulu daha sıkı olmalı).
**Öneri:** `skipVerification: true` opt-in olmazsa block. Şu an opt-out aslında "her zaman yarat" anlamına geliyor.
**Sahip:** A2

### P2-04 — login_attempts retention çok kısa
**Konum:** `backend/src/index.ts:378-390`
**Gözlem:** 1 saatten eski deletemany. Brute-force kanıtı 1 saat sonra yok oluyor; forensic + Sentry korelasyonu için yetersiz.
**Öneri:** Retention'ı 48 saat yap VEYA cleanup öncesi `auditLog` tablosuna archive (özellikle başarısız attempt'ler). En azından 24h.
**Sahip:** A2/A3

### P2-05 — `app` subdomain tenant resolution skip — explicit test
**Konum:** `backend/src/middleware/tenant.ts:64-69`
**Gözlem:** `app.neryth.com` host-based tenant resolution'ı atlıyor; tenant scoping JWT user.companyId üzerinden geliyor. auth.ts cross-validation `req.tenantId` set ise tetikleniyor — `app` durumunda `tenantSubdomain='app'` set ediliyor ama `tenantId` set edilmiyor, yani cross-validation atlanıyor. Bu kasıtlı (Sprint C1 fix), ama route handler'ların hepsi `req.user.companyId` kullanmazsa cross-tenant leak riski oluşur.
**Öneri:** Bir integration test yaz: `app.neryth.com` ile login → diğer tenant'ın companyId'sini path param/body ile yolla → 403/404 alıyor mu doğrula. Tüm `/api/*` route'ları için döngüsel test.
**Sahip:** A4/A5

### P2-06 — CSP `connectSrc: 'self', https:` çok geniş
**Konum:** `backend/src/index.ts:72`
**Gözlem:** `connectSrc: ["'self'", "https:"]` her HTTPS endpoint'e fetch açıyor. Eğer XSS payload bir şekilde geçerse exfil'i kolaylaştırır.
**Öneri:** Spesifik domain'lere daralt: `'self'` + Sentry ingest + S3 + (varsa) OpenAI API origin'i. Tipik: `[`'self'`, `https://*.sentry.io`, `https://api.openai.com`, `https://*.r2.cloudflarestorage.com`]`.
**Sahip:** A3

### P2-07 — `imgSrc: data:` üstüne `https:` — kontrolsüz
**Konum:** `backend/src/index.ts:71`
**Gözlem:** Her HTTPS imaj kaynağı yüklenebilir. Tracking pixel / cookie-less image exfil yüzeyi.
**Öneri:** `data:` kalsın ama `https:` yerine S3 endpoint + Cloudflare CDN domain'ine daralt.
**Sahip:** A3

### P2-08 — JWT_SECRET minimum 16 karakter — 32 olmalı
**Konum:** `backend/src/config/index.ts:74-76`
**Gözlem:** HS256 için 16 byte (128 bit) entropy yeterli görünür ama HMAC-SHA256 256-bit secret bekler. 16 char hex = 8 byte real entropy, çok az.
**Öneri:** `< 32` ise throw. Validate öneride zaten `openssl rand -hex 32` yazıyor — sadece check'i sıkılaştır.
**Sahip:** A3

---

## 4. P3 Önerileri (Polish / Nice-to-Have)

| # | Konu | Konum | Öneri |
|---|------|-------|-------|
| P3-01 | CSP styleSrc 'unsafe-inline' | `index.ts:69` | Google Fonts'u self-host'a al, unsafe-inline'ı kaldır |
| P3-02 | scriptSrc nonce | `index.ts:68` | İleride inline script gerekirse nonce mekanizması hazır olsun |
| P3-03 | CORS no-origin pass | `index.ts:135` | Monitoring counter ekle: kaç istek origin'siz geliyor, hangi path'lere |
| P3-04 | User cache invalidation | `auth.ts:13-34` | User update/deactivate'te `_clearUserCacheForTesting` benzeri prod path |
| P3-05 | aiRateLimit `validate: false` flag yok | `routes/ai.ts:20-35` | Diğer limiter'larla tutarlı olsun |
| P3-06 | Signed URL HMAC constant-time | `storageService.ts:verifyAndGetPath` | Bu denetimde okumadım, doğrula |
| P3-07 | 100.64.0.0/10 CGNAT range SSRF guard'da yok | `urlValidator.ts` | Edge case ama eklensin |
| P3-08 | Sentry PII scrubbing | `errorHandler.ts:140-146` | user.email/name Sentry'ye gönderiliyor mu kontrol et, gerekiyorsa scrub |
| P3-09 | /api/scan CSRF exempt | `csrf.ts:25` | QR scan endpoint state-changing yan etki yapıyor mu doğrula |

---

## 5. Runtime Verification Checklist (Sen PC'ye Dönünce)

Sandbox kalkmadığı için ben SSH ile koşamadım. Aşağıdaki 12 komutu sırayla çalıştır, çıktıları yapıştırırsan P0/P1 olup olmadığını dakikalar içinde tespit ederim.

### 5.1 HTTP yüzey headers
```bash
# Beklenen: HSTS, X-Frame-Options DENY, X-Content-Type-Options nosniff, CSP, Permissions-Policy, Referrer-Policy
curl -sI https://neryth.com | grep -iE 'strict-transport|x-frame|x-content|content-security|permissions|referrer|x-powered'

curl -sI https://app.neryth.com | grep -iE 'strict-transport|x-frame|x-content|content-security|permissions|referrer|x-powered'

curl -sI https://admin.neryth.com | grep -iE 'strict-transport|x-frame|x-content|content-security|permissions|referrer'
```

### 5.2 Cookie flags (login sonrası)
```bash
# Browser DevTools → Application → Cookies → app.neryth.com altında:
# access_token: HttpOnly ✓ Secure ✓ SameSite=Strict
# csrf-token:   HttpOnly ✗ (intentional) Secure ✓ SameSite=Strict
# refresh:      HttpOnly ✓ Secure ✓ SameSite=Strict + Path=/api/auth/refresh
```

### 5.3 Sensitive file expose check (hepsi 404 olmalı, asla 200)
```bash
for path in .env .git/config .git/HEAD backup.zip backup.tar.gz package.json.bak \
            wp-admin admin.php phpmyadmin .DS_Store config.json deploy.sh; do
    code=$(curl -s -o /dev/null -w "%{http_code}" "https://neryth.com/$path")
    echo "$path → $code"
done
```

### 5.4 Auth enforcement (hepsi 401 olmalı)
```bash
curl -s -o /dev/null -w "%{http_code}\n" https://app.neryth.com/api/v1/users
curl -s -o /dev/null -w "%{http_code}\n" https://app.neryth.com/api/v1/facilities
curl -s -o /dev/null -w "%{http_code}\n" https://app.neryth.com/api/v1/work-orders
curl -s -o /dev/null -w "%{http_code}\n" https://admin.neryth.com/api/v1/admin/users
```

### 5.5 robots.txt + security.txt baseline
```bash
curl -s https://neryth.com/robots.txt
curl -s https://neryth.com/.well-known/security.txt
# security.txt yoksa Mozilla policy önerir: contact + expires + acknowledgments
```

### 5.6 SSH — runtime baseline
```bash
ssh -i ~/.ssh/neryth kaan@86.105.4.3 'hostname; uptime; uname -r'
```

### 5.7 SSH — port surface
```bash
ssh -i ~/.ssh/neryth kaan@86.105.4.3 'ss -tlnp | grep LISTEN'
# Beklenen: 22 (ssh), 80+443 (caddy/nginx) PUBLIC; postgres/redis sadece 127.0.0.1 veya docker network
```

### 5.8 SSH — Docker container surface
```bash
ssh -i ~/.ssh/neryth kaan@86.105.4.3 'docker ps --format "{{.Names}}\t{{.Ports}}"'
# Beklenen: postgres + redis ports'u boş ya da 127.0.0.1: prefix'li
```

### 5.9 SSH — UFW / iptables
```bash
ssh -i ~/.ssh/neryth kaan@86.105.4.3 'sudo ufw status numbered 2>/dev/null || sudo iptables -L INPUT -n --line-numbers'
```

### 5.10 SSH — fail2ban
```bash
ssh -i ~/.ssh/neryth kaan@86.105.4.3 'sudo fail2ban-client status 2>/dev/null && sudo fail2ban-client status sshd 2>/dev/null'
# Yoksa: jail kurulması P2 öneri
```

### 5.11 SSH — Postgres role least-privilege
```bash
ssh -i ~/.ssh/neryth kaan@86.105.4.3 'docker exec neryth-postgres psql -U postgres -d neryth -c "SELECT rolname, rolsuper, rolcanlogin, rolcreatedb, rolcreaterole FROM pg_roles WHERE rolcanlogin = true ORDER BY rolname;"'
# Beklenen: neryth_app rolu var, rolsuper=f, rolcreatedb=f, rolcreaterole=f (v7.2 sprint'inde daraltıldı)
```

### 5.12 SSH — nginx/caddy access log baseline (anomali pattern aramak için)
```bash
ssh -i ~/.ssh/neryth kaan@86.105.4.3 'sudo tail -1000 /var/log/caddy/access.log 2>/dev/null | head -50'
# Veya docker logs caddy --tail 200
# 401/403/404 oranı, distinct IP sayısı, /api/* prefix dışı bot scan'leri (.env, .git, /admin) say
```

---

## 6. Sonuç & Sırada Ne Var

- **Kod taraflı status: PASS_WITH_HARDENING_SUGGESTIONS.** Hiçbir P0/P1 yok. 8 P2 + 9 P3 var, tamamı sertleştirme.
- **Müşteri öncesi durum:** v7.2 sprint sonrası baseline güçlü, beta açılabilir seviyede zaten. P2-05 (`app` subdomain integration test) tek "yapın diye direkt öneri" — diğerleri post-launch sırasıyla işlenebilir.
- **Runtime doğrulaması bekliyor** — bölüm 5'teki 12 komutu sen koş, çıktıyı paste et, P0/P1 olup olmadığına bakarız.

### Önerilen Sıra (yeni session)

1. Runtime checklist'i koş, çıktıyı yapıştır
2. Eğer hepsi temizse: P2-05 integration test (1-2h, A4 işi)
3. P2-01 + P2-02 (DNS rebinding + IPv6) → urlValidator.ts üstünde (~1h, A3)
4. P2-04 login_attempts retention (~30dk, A2)
5. P2-03 webhook URL verification default sıkılaştır (~30dk, A2)
6. Geri kalan P2/P3 backlog'a düşsün

---

**Generated:** 12 May 2026
**Method:** Static analysis, defansif kod review, A3 skill yetkisi dahilinde
**Files reviewed:** middleware/{auth,tenant,csrf,sanitize,errorHandler,index}.ts, config/index.ts, routes/{webhooks,ai}.ts, utils/urlValidator.ts, index.ts (entry point)
**Not reviewed (next iteration):** storageService HMAC verify, webhookService delivery path, tenantPrisma extension, godDashboard route, externalApi route, sensorReadings, RAG service security boundary
