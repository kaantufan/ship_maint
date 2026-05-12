# Neryth — Sentry Hata Tespit & Fix Planı (7 Mayıs 2026)

## 1. Sentry Açık Issue Envanteri

| ID | Hata | URL | Events | Users | Yaş | Status |
|----|------|-----|-------:|------:|-----|--------|
| NERRYTH-BACKEND-5 | `Error: Work order not found` | `GET /api/work-orders/{id}/comments` | 3 | 1 | 15 sa | New |
| NERRYTH-BACKEND-4 | `SyntaxError: Expected property name or '}' in JSON at position 1` | `POST /api/auth/forgot-password` | 4 | 0 | 1 g | New |
| NERRYTH-BACKEND-3 | `Error: Origin not allowed` | `GET /api/health` | 1 | 0 | 1 g | New |
| NERRYTH-BACKEND-2 | `Error: ENOENT: no such file or directory, stat` | `GET /api/v1/this-route-does-not-exist`, `GET /api/.env` | 330 | 0 | 1 hf | Ongoing |
| NERRYTH-BACKEND-1 | `Error: Origin not allowed by CORS` | `POST /api/auth/login` | 15 | 0 | 1 hf | Ongoing |

Toplam yaklaşık 353 event, ama gerçek user-facing problem yalnızca **1 user / 3 event** (NERRYTH-BACKEND-5). Kalan 350 event tamamen log-noise — bot taraması, malformed request, yanlış origin.

## 2. Root Cause Analizi

### 2.1 NERRYTH-BACKEND-5 — Work order not found
- `backend/src/services/workOrderCommentService.ts:47` `throw new Error('Work order not found')`.
- `backend/src/routes/workOrderComments.ts:46` GET handler'da `catch (error) { next(error); }` — Error message'a göre status code mapping **yok**.
- Sonuç: `errorHandler.ts:49` generic 500 dönüyor + Sentry'e capture ediliyor.
- Frontend muhtemelen retry/polling yaptığı için 1 user → 3 event kayması var.
- Asıl sebep: kullanıcının frontend state'inde stale work-order ID'si — şu hâlde ya WO başka tenant'tan ya da soft-delete olmuş bir kayıttan geliyor (Seer notu da bunu söylüyor).

### 2.2 NERRYTH-BACKEND-4 — JSON SyntaxError
- `express.json()` body parser malformed JSON gördüğünde `SyntaxError` atıyor (`type === 'entity.parse.failed'`).
- Hiçbir yerde özel handle edilmediği için → errorHandler 500 + Sentry.
- Beklenen davranış: 400 Bad Request, Sentry'e gitmeyecek.

### 2.3 NERRYTH-BACKEND-3 — Origin not allowed
- `index.ts:132` null origin (data:/sandboxed iframe) için `callback(new Error('Origin not allowed'))`.
- `index.ts:180-188` CORS handler **sadece** `"not allowed by CORS"` substring'ini yakalıyor → bu hata düşmüyor → errorHandler 500 + Sentry.

### 2.4 NERRYTH-BACKEND-2 — ENOENT
- 330 event tamamen bot taraması (`/api/.env`, `/api/v1/this-route-does-not-exist`, vb.).
- `app.use(express.static(frontendPath))` SPA fallback'inden önce / sonra `stat()` çağrılıyor.
- ENOENT hata Sentry'e gidiyor.

### 2.5 NERRYTH-BACKEND-1 — Origin not allowed by CORS
- 15 event. CORS handler 403 dönüyor (`index.ts:180`) ama Sentry @sentry/node otomatik instrument'ı (auto Express integration) hata throw'ını yakalıyor → Sentry'e gönderiyor.
- Çözüm: Sentry `beforeSend` filter ya da `ignoreErrors` ile mesaj string'i bazlı drop.

## 3. Fix Stratejisi

Tek prensip: **Kullanıcı/girdi kaynaklı 4xx hataları Sentry'e gitmesin. Sentry sadece beklenmedik 5xx için.**

### 3.1 Yapılacak Değişiklikler

| # | Dosya | Değişiklik |
|---|-------|------------|
| 1 | `utils/errors.ts` | `HttpError` tabanlı `NotFoundError`, `ForbiddenError`, `BadRequestError`, `UnauthorizedError`, `ConflictError` sınıfları. Her biri `statusCode` ve `code` taşır. |
| 2 | `services/workOrderCommentService.ts` | `Error('Work order not found')` → `NotFoundError('Work order not found')`. Aynı şekilde `Comment not found`, `Not authorized…` → uygun custom class. |
| 3 | `routes/workOrderComments.ts` | Catch bloklarında basitleştir — service custom class atıyor, errorHandler global olarak yakalayacak. |
| 4 | `middleware/errorHandler.ts` | (a) `HttpError instanceof` check → o status'le response. (b) `SyntaxError + entity.parse.failed` → 400 BAD_REQUEST. (c) CORS mesajları → 403. (d) ENOENT → 404. (e) Sentry capture **sadece** 5xx için. |
| 5 | `index.ts` | CORS hata handler'ını "not allowed by CORS" + "Origin not allowed" tamamen kapsayacak şekilde genişlet (defansif çift katman). |
| 6 | `config/sentry.ts` | `beforeSend` filter'ında HttpError 4xx olanları drop. `ignoreErrors`'a CORS/Work order/ENOENT mesajları ekle (defansif). |

### 3.2 Tek Tek Fix

**Fix 1 — utils/errors.ts**: Yeni `HttpError` base + 5 alt sınıf.

**Fix 2 — workOrderCommentService.ts**: 4 throw site'ı custom error sınıfına geçir.

**Fix 3 — workOrderComments.ts**: GET/POST/PUT/DELETE catch bloklarını sadeleştir (artık global handler hallediyor).

**Fix 4 — errorHandler.ts**: 
```
if (err instanceof HttpError) → status = err.statusCode, code = err.code, NO Sentry
else if (SyntaxError + body parse) → 400 BAD_REQUEST, NO Sentry
else if (msg includes "not allowed by CORS"|"Origin not allowed") → 403, NO Sentry
else if (err.code === 'ENOENT') → 404, NO Sentry
else → 500 + Sentry capture (yalnız bu durumda)
```

**Fix 5 — index.ts CORS Guard**: CORS error handler'ı genişlet:
```
if (msg includes "not allowed by CORS" || msg.startsWith("Origin not allowed")) → 403
```

**Fix 6 — sentry.ts beforeSend**: 
```
ignoreErrors += ['Origin not allowed', 'Origin not allowed by CORS', 'Work order not found',
                 'Comment not found', 'ENOENT', 'entity.parse.failed', 'Unexpected token']
beforeSend: hint.originalException instanceof HttpError → return null
```

## 4. Beklenen Etki
- NERRYTH-BACKEND-1, 2, 3, 4, 5 → tamamen susar.
- Frontend artık 500 yerine net 4xx alıyor — toast mesajları doğru türlerde gösterilebilir.
- Sentry kotası ve sinyal/gürültü oranı dramatik düzelir.

## 5. Doğrulama
- `cd backend && npx tsc --noEmit` → 0 error.
- `cd backend && npx vitest run src/middleware/errorHandler.test.ts` → mevcut test yeşil.
- (Opsiyonel) Yeni minik test: stub HttpError → 404 + no Sentry.

## 6. Deploy
1. Lokalde commit + push (`v7` branch).
2. Sunucuda `git pull && docker compose -f docker-compose.prod.yml up -d --build backend worker`.
3. Sentry'de 5 issue'yu **Resolve** olarak işaretle (otomatik archive).
