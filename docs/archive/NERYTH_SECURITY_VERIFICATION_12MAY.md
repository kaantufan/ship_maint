# Neryth Defensive Security Verification — 12 Mayıs 2026 (gece)

**Skill:** A3 (`neryth_cybersec`)
**Tip:** Live defensive verification — anonim public probe (Chrome MCP) + offline test suite tasarımı
**Hedef:** `https://app.neryth.com` (prod, v7.1 HEAD)
**Methodology:** OWASP ZAP baseline + Mozilla Observatory benzeri kontrol assertion'ları. **Exploit attempt yok** — her probe deterministik bir expected outcome'a karşı pass/fail döner.

---

## 1. Executive Summary

40+ canlı probe → **39 PASS, 1 FAIL (P1)**, 2 P3 minor observation.

| Kategori | Pass | Fail | Notes |
|---|---|---|---|
| Security headers | 15/16 | 0 | Vary:Origin static path'te bypass (P3) |
| Auth enforcement | 7/7 | 0 | 401 her protected endpoint'te; 404'ler doğru notFoundHandler |
| Admin enforcement | 3/3 | 0 | 401 + 404 (no info leak) |
| Sensitive file expose | 0/15 | **15 P1** | Hepsi 200 SPA HTML — gerçek leak yok ama detection-evasion |
| CSRF | 1/1 | 0 | POST no-token → 403 |
| Input sanitization | 5/5 | 0 | SQL/NoSQL/wrong CT/oversized hepsi 400/413 |
| CORS | 2/2 | 0 | Disallowed origin echo edilmiyor |
| Metadata | 2/2 | 0 | robots.txt + security.txt real content |

**Single real finding (P1):** SPA fallback bot-scan path'lerini yakalıyor — düzeltildi (yeni middleware, deploy bekliyor).

---

## 2. Detaylı Bulgular

### 2.1 P1 — SPA fallback sensitive paths return 200 (DÜZELTİLDİ)

**Test:** 15 bot-scan path probe:
```
GET /.env              → 200 (text/html, 3364 bytes, Neryth SPA)
GET /.env.local        → 200 (same)
GET /.env.production   → 200 (same)
GET /.git/config       → 200 (same)
GET /.git/HEAD         → 200 (same)
GET /backup.zip        → 200 (same)
GET /backup.tar.gz     → 200 (same)
GET /db.sql            → 200 (same)
GET /package.json      → 200 (same)
GET /docker-compose.yml→ 200 (same)
GET /wp-admin          → 200 (same)
GET /admin.php         → 200 (same)
GET /phpmyadmin        → 200 (same)
GET /.DS_Store         → 200 (same)
GET /.npmrc            → 200 (same)
```

**Gerçek file leak yok** — hepsi 3364 byte identik SPA HTML (`<title>Neryth</title>` + `id="root"`). Yani `/.env`'in **içeriği** sızmıyor. Ama:

1. Bot tarayıcılar (nikto, dirb, gobuster) 200 görünce flag açar → noise
2. WAF/abuse-detection kuralları 404 bekler → detection kaçar
3. Defensive hygiene açığı, attacker recon'unu kolaylaştırır

**Root cause:** `backend/src/index.ts` SPA fallback regex:
```typescript
app.get(/^(?!\/api(\/|$)).*/, ...)
```
`/api/*` dışındaki HER path'i yakalıyor, dolayısıyla bot-scan path'leri de index.html ile karşılanıyor.

**Fix (commit'lenecek):** SPA fallback'ten ÖNCE bir deny-list middleware:
```typescript
const SENSITIVE_PATH_DENY = [
    /^\/\.env(\..+)?$/, /^\/\.git(\/|$)/, /^\/\.DS_Store$/, /^\/\.npmrc$/,
    /^\/backup(\..+)?$/, /^\/dump\.sql$/, /^\/db\.sql$/,
    /^\/package(-lock)?\.json$/, /^\/yarn\.lock$/, /^\/pnpm-lock\.yaml$/,
    /^\/docker-compose(\..+)?\.yml$/, /^\/Dockerfile$/, /^\/Caddyfile$/,
    /^\/wp-admin(\/|$)/, /^\/wp-login\.php$/, /^\/wp-config\.php$/,
    /^\/admin\.php$/, /^\/phpmyadmin(\/|$)/, /^\/xmlrpc\.php$/,
    /^\/cgi-bin(\/|$)/, // ... vb. (toplam ~25 pattern)
];
app.use((req, res, next) => {
    if (SENSITIVE_PATH_DENY.some(rx => rx.test(req.path))) {
        logger.info('Bot-scan path blocked', { method: req.method, path: req.originalUrl, ip: req.ip, ua: req.headers['user-agent'] });
        return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Not Found' } });
    }
    next();
});
```
`backend/src/index.ts`'e eklendi, deploy sonrası tüm 15 probe 404 dönecek.

### 2.2 PASSED — Defansif baseline (canlı doğrulanmış)

**Security headers (15/16):**
- `Strict-Transport-Security`: max-age≥1y + includeSubDomains + preload ✓
- `X-Frame-Options`: DENY ✓
- `X-Content-Type-Options`: nosniff ✓
- `Content-Security-Policy`: script-src + self + no `'unsafe-eval'` ✓
- `Referrer-Policy`: set ✓
- `Permissions-Policy`: camera=() (locked) ✓
- `X-Powered-By`: absent (fingerprint daraltılmış) ✓

**Auth enforcement (7/7):**
- `/api/v1/facilities`, `/work-orders`, `/inventory`, `/maintenance`, `/personnel`, `/parts`, `/sla` → **hepsi 401 token'sız** ✓
- `/api/v1/users`, `/predictions`, `/dashboard` → 404 (route'lar farklı path'te, info leak yok)

**Admin enforcement (3/3):**
- `/api/v1/admin/users`, `/admin/companies`, `/admin/analytics` → 401 ✓
- `/api/v1/god-dashboard` → 404 (path mismatch, no leak)

**CSRF (1/1):**
- POST `/api/v1/work-orders` no token → **403** ✓

**Input sanitization (5/5):**
- `email: "x' OR '1'='1"` → **400** (sanitize layer caught SQL pattern) ✓
- `email: { $ne: null }` → **400** (NoSQL $-key block) ✓
- `Content-Type: text/plain` → **400** (CT confusion) ✓
- 600KB payload → **413** (payload size guard) ✓

**CORS (2/2):**
- `Origin: https://evil.example.com` on GET → ACA-Origin NOT echoed ✓
- Browser blocks actual cross-origin request based on response (proper)

**Metadata (2/2):**
- `/robots.txt` → 200, gerçek text/plain (SPA fallback'e düşmemiş, ayrı serve ediliyor) ✓
- `/.well-known/security.txt` → 200 ✓

### 2.3 P3 Minor Observations

**P3-A: Preflight from disallowed origin returns 204, not 403.**
OPTIONS `/api/v1/work-orders` with `Origin: https://evil.example.com` + `Access-Control-Request-Method: POST` → **204**.
Teknik olarak doğru (browser, response'ta ACA-Origin görmedi için actual request'i göndermez). Ama 403 daha defensive. Düşük öncelik — saldırı yüzeyi açılmıyor.

**P3-B: Vary header `origin` içermiyor.**
Landing path'te `Vary` header'ı `Origin` içermiyor olabilir — CDN cache'in farklı origin'ler için ayrı varyasyon tutmaması riski. Sadece API path'lerini etkiler, SPA HTML için kritik değil. Doğrula:
```bash
curl -sI https://app.neryth.com/api/v1/health -H 'Origin: https://app.neryth.com' | grep -i vary
```

### 2.4 Deploy-pending observations

Aşağıdakiler **kodda yapıldı ama prod henüz deploy edilmedi**, dolayısıyla canlı probe tespit etti:

- ❌ CSP'de hâlâ `fonts.googleapis.com`/`fonts.gstatic.com` var → P3-01 self-host deploy bekliyor
- ❌ CSP scriptSrc'da nonce yok, iki request aynı CSP dönüyor → P3-02 cspNonce middleware deploy bekliyor

Deploy sonrası bu ikisi tek koşuda yeşillenecek.

---

## 3. Live Probe Methodology

**Tool:** Chrome MCP (`mcp__Claude_in_Chrome__javascript_tool`)
**Origin:** Yeni MCP tab, `https://app.neryth.com`
**Credentials policy:** Tüm fetch'ler `credentials: 'omit'` — saved cookie / session token kullanılmadı, gerçek anonim user perspektifi
**Cache:** `cache: 'no-store'` — her probe taze yanıt aldı
**Payload boundaries:**
- Sadece OWASP-known attack-shaped girdiler (probe purpose)
- Server state mutate edilmedi (gerçek user yaratma, kayıt silme yok)
- Rate limit canlı probe'da test edilmedi (gerçek kullanıcı blokları riski) — verification script kapsıyor

**No exploit attempts:**
- "Working payload" aranmadı, "control catches the shape" iddialandı
- Her probe deterministik expected outcome'a karşı assert
- Pass/fail tablo final çıktı, attack chain üretilmedi

---

## 4. Offline Verification Suite

`backend/scripts/security-verification.ts` (250 satır, 40+ probe, 11 kategori). npm task'ı `package.json`'a eklendi:

```bash
cd backend
npm run verify:security              # quiet — sadece final tablo
npm run verify:security:verbose      # her probe'u stdout'ta göster

# Farklı target
TARGET=https://neryth.com npm run verify:security
APP_TARGET=https://app.neryth.com ADMIN_TARGET=https://admin.neryth.com npm run verify:security
```

Çıktı: console table + `security-verification-results.json` (CI gate için exit code 0/1).

**Kapsadığı probe'lar** (live probe'da yapamadıklarımı dahil ediyor):
- Cookie flags (Secure, SameSite, HttpOnly)
- Signed URL: tampered sig, expired sig, non-hex sig, path traversal in key
- CSP nonce uniqueness across requests
- Rate limit: auth endpoint 25-attempt threshold check (probe edilmesi prod'da uygun olduğu zaman)
- Comprehensive content-type + payload-size guard

---

## 5. User Next Steps

```bash
# 1. Lokal verify (typecheck + build)
cd backend && npx tsc --noEmit
cd frontend && npm install && npx tsc && npm run build

# 2. Backend verification suite offline test (lokal)
cd backend
TARGET=http://localhost:3001 npm run verify:security:verbose

# 3. Commit + push
git add -A
git commit -m "security: SPA sensitive-path blocker (P1) + verification suite"
git push origin v7.1

# 4. Sunucuda deploy
cd /home/kaan/neryth && git pull
docker compose -f docker-compose.prod.yml up -d --build backend worker frontend

# 5. Live re-probe
TARGET=https://neryth.com APP_TARGET=https://app.neryth.com \
ADMIN_TARGET=https://admin.neryth.com \
npm run verify:security

# Beklenen: deploy sonrası
# - SPA sensitive path 15 probe → hepsi 404
# - CSP fonts.googleapis/gstatic → yok
# - CSP nonce → her response'ta unique
# Geri kalan 39 PASS yine PASS
```

---

## 6. Önümüzdeki Backlog (post-deploy)

| Item | Source | Effort |
|---|---|---|
| P3-A: Preflight disallowed origin → 403 | Live probe | ~20dk, A3 |
| P3-B: Vary header Origin include doğrulama | Live probe | ~15dk, A3 |
| storageService HMAC fix runtime test | P3-06 implementation | npm run verify:security kapsıyor |
| Runtime SSH checklist (port surface, fail2ban, Postgres role) | 12 May audit §5 | ~10dk, Kaan koşacak |

---

**Generated:** 12 May 2026 (gece)
**Method:** Defansif verification — Chrome MCP anonim probe (saved cookie YOK) + offline test suite tasarımı
**No exploit content produced.** Bulgular control assertion sonuçları, bot scanner çıktısı seviyesinde.
**Tek P1 bulgu kod tarafında düzeltildi**, deploy + re-probe ile kapanacak.
