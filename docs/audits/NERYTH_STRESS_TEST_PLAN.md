# Neryth — Stres Testi Planı (6 Mayıs 2026)

> **Hedef:** neryth.com production altyapısının beta öncesi yük taşıma kapasitesini, kırılma noktasını ve darboğazlarını ölçmek.
> **Yaklaşım:** Endüstri standardı 4'lü senaryo + 4 dikey kapsam + Lighthouse Core Web Vitals.
> **Onay:** Kaan, 6 May 2026 — Production hedef seçildi, tam set + 4 kapsam.

---

## 1. Kapsam Matrisi

| # | Kapsam | Hedef Endpoint(ler) | Riski | Auth |
|---|--------|---------------------|-------|------|
| K1 | Auth + CRUD critical path | `/api/auth/login`, `/api/workOrders`, `/api/personnel`, `/api/facilities` | Cloudflare rate-limit, account lockout, Turnstile | JWT zorunlu |
| K2 | RAG / AI chat | `/api/ai/chat`, `/api/ai/chat/stream` | Ollama OOM, embedding queue saturation, aiRateLimit | JWT zorunlu |
| K3 | Multi-tenant izolasyon | `/api/facilities`, `/api/personnel` (5-10 tenant paralel) | Cross-tenant leak, queue contention, pool exhaustion | JWT × N tenant |
| K4 | Frontend + Lighthouse | `https://neryth.com`, `https://app.neryth.com/login` | Yok (read-only) | Yok |

---

## 2. Senaryo Seti (4 standart yük profili)

### S1 — Smoke Test (sanity)
- **VU:** 1
- **Süre:** 1 dakika
- **Amaç:** Sistem cevap veriyor mu, scriptler çalışıyor mu, abort gate.
- **Abort:** İlk hata → diğer senaryolar iptal.

### S2 — Load Test (beta capacity)
- **VU:** 50 (sabit)
- **Süre:** 5 dakika
- **Amaç:** Beta için 50 eşzamanlı kullanıcı kaldırabilir miyiz?
- **Pass kriteri:** p95 < 1500ms, error rate < 1%.

### S3 — Stress Test (kırılma noktası)
- **VU:** 0 → 50 → 100 → 150 → 200 (ramp 1dk her kademe)
- **Süre:** ~10 dakika
- **Amaç:** Sistem hangi kullanıcı sayısında çöker?
- **Abort:** p95 > 3000ms veya error rate > 10% → bir önceki kademe = kapasite tavanı.

### S4 — Spike Test (ani trafik)
- **VU:** 5 → 100 (30 saniyede) → 5
- **Süre:** 2 dakika
- **Amaç:** Ani trafik patlamasında DB pool / connection / queue ne yapıyor?
- **Pass kriteri:** Spike süresince hata < 5%, recovery < 30 sn.

---

## 3. Üretim Ortamı Riskleri (Cloudflare Önbelleği)

Production neryth.com **Cloudflare proxied**. Bu önemli:

1. **Cloudflare Rate Limiting** muhtemelen 100-200 req/dk eşiğinde devreye girecek. Bu testin üst sınırını belirleyebilir.
2. **Turnstile** login endpoint'inde aktif (`TURNSTILE_SECRET_KEY` set). Programatik login için **TEST_TOKEN** ortam değişkeniyle önceden alınmış JWT kullanılacak.
3. **CF-Connecting-IP** kullanılıyor → tüm test trafiği aynı IP'den gelecek, brute-force koruması erken devreye girebilir.
4. **WAF** SQL injection / XSS pattern'lerini filtreliyor — test payload'larında zararsız veri.

**Sandbox IP** Cloudflare için yeni bir IP. WAF challenge tetiklenebilir → smoke test bunu önce tespit edecek.

---

## 4. Abort Kriterleri (Otomatik)

Her senaryo için k6 thresholds tanımlı:

```js
thresholds: {
  http_req_failed: ['rate<0.05'],          // %5 üstü hata = abort
  http_req_duration: ['p(95)<3000'],       // p95 3sn üstü = abort
  http_req_duration{endpoint:health}: ['p(99)<500'],
}
```

**Manuel abort gerekçeleri:**
- Cloudflare 1015 (rate limit) status — testi durdur, beklemeye al
- 503 Service Unavailable — backend down, prod kullanıcılarını koruma modu
- 5xx oranı 30sn boyunca > 20% — kritik bir şey kırıldı

---

## 5. Metrikler ve Raporlama

Her senaryo için kayıt:

| Metrik | Açıklama |
|--------|----------|
| `http_req_duration` p50/p95/p99 | Latency dağılımı |
| `http_req_failed` rate | Hata oranı |
| `http_reqs` total + `iterations` | Toplam istek + iterasyon |
| `vus` / `vus_max` | Eşzamanlı kullanıcı |
| `data_received` / `data_sent` | Bandwidth |
| Custom: `login_duration`, `chat_duration` | İş seviyesi |

Çıktılar `stress-test/reports/` altında JSON + summary HTML olarak.

---

## 6. Çalıştırma Sırası ve Bağımlılıklar

```
[1] Smoke (1 VU, 1dk)            ← abort gate
     │ pass
     ▼
[2] Load (50 VU, 5dk)             ← beta capacity verdict
     │ pass
     ▼
[3] Spike (0→100 VU, 30sn)        ← ani trafik
     │ pass
     ▼
[4] Stress (ramp 0→200)           ← kırılma noktası
     │ done
     ▼
[5] RAG chat (10 VU concurrent)   ← Ollama bottleneck
     │ done
     ▼
[6] Multi-tenant (5 tenant ×10VU) ← izolasyon + queue
     │ done
     ▼
[7] Lighthouse (landing+login)    ← frontend perf
     │
     ▼
[8] NERYTH_STRESS_TEST_RESULTS.md (rapor)
```

---

## 7. JWT Hazırlığı

Production'da Turnstile zorunlu olduğu için k6 doğrudan login atamıyor. İki yol:

### Yol A (önerilen) — Manuel JWT export
```bash
# 1) Tarayıcıda app.neryth.com'a normal login ol
# 2) DevTools > Application > Cookies > access_token kopyala
# 3) Sandbox'a env olarak gir:
export NERYTH_TEST_TOKEN="eyJhbGciOi..."
export NERYTH_TENANT_HOST="kaan.app.neryth.com"  # subdomain
```

### Yol B — TURNSTILE_SECRET_KEY geçici unset
- **Önerilmez (canlı sistemde)**, çünkü test süresi boyunca bot koruması düşer.

Token olmadan **K1, K2, K3** çalışmaz. Bu durumda sadece:
- `/api/health`, `/api/health/ready`, `/api/health/live`, `/api/auth/branding` (public) test edilebilir
- Lighthouse her halükarda çalışır
- Smoke + Load + Stress + Spike "public-only mod"da ileri gider, raporda flagger.

---

## 8. Ship/No-Ship Kriterleri (Beta GO için)

| Senaryo | Pass | Marginal | Fail |
|---------|------|----------|------|
| Smoke | error=0, p99<500ms | error<1% | herhangi 5xx |
| Load 50 VU | p95<1.5s, err<1% | p95<2s, err<2% | p95>2s veya err>2% |
| Stress | 100 VU'da hayatta | 75 VU | <50 VU'da çöker |
| Spike | recovery<30sn | <60sn | iyileşmiyor |
| RAG | 5 concurrent ok | 3 ok | 1'de bile yığılma |
| Multi-tenant | leak yok, eşit dağılım | yok / hafif imbalance | leak var |
| Lighthouse | LCP<2.5s, CLS<0.1 | LCP<4s | LCP>4s |

**Beta GO** = Smoke+Load+Spike PASS, Stress en az 75 VU, RAG en az 3 concurrent, Lighthouse Marginal.
**Beta NO-GO** = Smoke fail VEYA Load fail VEYA RAG 1 VU'da yığılma.

---

## 9. Dosya Yapısı

```
stress-test/
├── scripts/
│   ├── lib/
│   │   ├── config.js           # Hedef URL, tenant ayarları, threshold'lar
│   │   └── auth.js             # Token enjeksiyonu, public mod fallback
│   ├── 01-smoke.js             # S1
│   ├── 02-load.js              # S2
│   ├── 03-stress.js            # S3
│   ├── 04-spike.js             # S4
│   ├── 05-rag-chat.js          # K2
│   ├── 06-multi-tenant.js      # K3
│   └── run-all.sh              # Orkestratör (sıralı çalıştırma)
├── reports/
│   ├── 01-smoke.json
│   ├── 02-load.json
│   ├── ...
│   └── lighthouse-*.html
└── README.md
```
