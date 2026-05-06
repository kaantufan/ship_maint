# Faz 1 — Altyapı & Config Detaylı Uygulama Planı

> **Tarih:** 23 Nisan 2026
> **Kapsam:** A-01, A-02, A-03, A-11 (blocker) + B-11, B-14 (high)
> **Tahmini süre:** 6-8 saat tek geliştirici
> **Kararlar:** OpenAI API (primary), Backblaze B2 (backup), faz sıralı yürütme
> **Uygulama sırası:** Her madde tek tek, sonra toplu test

---

## ADIM 1/6 — A-03: pgvector Extension Migration

### Mevcut durum
- Schema'da `postgresqlExtensions = ["vector"]` tanımlı ama **CREATE EXTENSION SQL'i hiçbir migration'da yok**.
- Doğrulama: `grep -r "CREATE EXTENSION.*vector" backend/prisma/migrations/` → 0 sonuç.
- Fresh DB'de RAG insert 500 verir.

### Yapılacak
1. Yeni migration klasörü: `backend/prisma/migrations/20260423000000_add_pgvector_extension/`
2. İçine `migration.sql` dosyası:
   ```sql
   -- pgvector extension for RAG embeddings
   CREATE EXTENSION IF NOT EXISTS vector;
   ```
3. `migration_lock.toml` aynı kalır (provider = postgresql).

### Doğrulama
```bash
cd backend
npx prisma migrate status      # yeni migration pending görünmeli
# Local DB'de test:
docker compose exec db psql -U postgres -d neryth -c "\dx vector"
```

### Rollback
`DROP EXTENSION vector CASCADE;` — RAG verisi silinir ama extension kaldırılır.

**Süre:** 15 dk

---

## ADIM 2/6 — B-11: User.phone + WorkOrderStatus.ON_HOLD Migration

### Mevcut durum (doğrulandı)
- `schema.prisma` User modelinde **phone alanı YOK** (WhatsApp için gerekli)
- WorkOrderStatus enum'ında `ON_HOLD` YOK (ama `whatsappService.ts` `handleRejectWorkOrder()` içinde `status: 'ON_HOLD'` atıyor — prod'da tip hatası döner)
- `emailVerified` alanı var mı kontrol: gerekirse eklenecek

### Yapılacak
1. `backend/prisma/schema.prisma` düzenle:
   ```prisma
   enum WorkOrderStatus {
     DRAFT
     OPEN
     IN_PROGRESS
     ON_HOLD         // YENİ — WhatsApp reject ve manuel hold için
     COMPLETED
     CANCELLED
   }

   model User {
     // ... mevcut alanlar
     phone        String?   // YENİ — WhatsApp bildirim için, E.164 formatı
     phoneVerified Boolean  @default(false)  // YENİ
     emailVerified Boolean  @default(false)  // (varsa geç)
     // ...
   }
   ```
2. Migration oluştur:
   ```bash
   cd backend
   npx prisma migrate dev --name add_phone_and_on_hold_status --create-only
   # --create-only: SQL üret ama uygulama — önce review edilsin
   ```
3. Üretilen SQL'i incele, phone için index ekle:
   ```sql
   CREATE INDEX "User_phone_idx" ON "User"("phone") WHERE phone IS NOT NULL;
   ```

### Doğrulama
```bash
npx prisma migrate status
npx prisma generate
cd ../backend && npx tsc --noEmit
# whatsappService.ts tip kontrolü: ON_HOLD artık enum'da → 0 hata
```

### Rollback
- Migration'ı reverse: `npx prisma migrate resolve --rolled-back`
- Manuel: `ALTER TYPE WorkOrderStatus DROP VALUE 'ON_HOLD';` (PostgreSQL'de enum value silmek için type'ı recreate etmek gerekir, tehlikeli)

**Süre:** 30 dk

---

## ADIM 3/6 — A-02: OpenAI API Prod Yapılandırması

### Mevcut durum
- `aiProviderService.ts` Ollama/OpenAI/Anthropic soyutlaması var (doğrulandı)
- Default `AI_PROVIDER` env'de muhtemelen `ollama`
- Prod'da Ollama yok → OpenAI'ya geçeceğiz

### Yapılacak
1. `backend/src/config/aiConfig.ts` dosyasını aç, default değerleri gözden geçir:
   - `OPENAI_API_KEY` zorunlu (eğer AI_PROVIDER=openai)
   - `OPENAI_CHAT_MODEL` default: `gpt-4o-mini` (cost-performance)
   - `OPENAI_EMBEDDING_MODEL` default: `text-embedding-3-small` (1536 dim, ucuz)
   - `EMBEDDING_DIMENSION` 1536 (pgvector HNSW index uyumlu)
2. `aiProviderService.ts` createChatModel'da validation:
   ```typescript
   if (config.provider === 'openai' && !process.env.OPENAI_API_KEY) {
     throw new AIProviderError('OPENAI_API_KEY missing', 'openai', 'CONFIG_ERROR');
   }
   ```
3. Rate limiting OpenAI için ayarla: 3500 req/min default, ama biz 500/dk sınır koyalım (cost control).
4. Cost tracking: `backend/src/services/ai/costTracker.ts` oluştur (yoksa). Her chat completion sonrası:
   ```typescript
   const inputCost = (promptTokens / 1000) * 0.00015;   // gpt-4o-mini input
   const outputCost = (completionTokens / 1000) * 0.0006; // gpt-4o-mini output
   await prisma.aiCostLog.create({ companyId, facilityId, inputTokens, outputTokens, costUsd });
   ```
5. Prisma model ekle `AiCostLog`:
   ```prisma
   model AiCostLog {
     id            String   @id @default(uuid())
     companyId     String
     facilityId    String?
     provider      String
     model         String
     inputTokens   Int
     outputTokens  Int
     costUsd       Decimal  @db.Decimal(10, 6)
     userId        String?
     chatbotType   String?
     createdAt     DateTime @default(now())
     
     company       Company  @relation(fields: [companyId], references: [id])
     @@index([companyId, createdAt])
     @@index([companyId, facilityId])
   }
   ```

### Doğrulama
```bash
# Local test (API key gerçek gerekli):
OPENAI_API_KEY=sk-... AI_PROVIDER=openai npm run dev
curl -X POST http://localhost:3001/api/ai/chat \
  -H "Authorization: Bearer $JWT" \
  -d '{"message":"merhaba","chatbotType":"HELP"}'
# Yanıt gelmeli, DB'de AiCostLog kaydı oluşmalı
```

### Rollback
`AI_PROVIDER=ollama` ile geri dön (eğer Ollama container'ı varsa).

**Süre:** 1-1.5 saat

---

## ADIM 4/6 — A-01: docker-compose.prod.yml'a Redis + Worker

### Mevcut durum (doğrulandı)
- Prod compose 3 servis (db, backend, frontend), Redis ve worker yok.
- Dev compose'da Redis tanımı var — örnek alınacak.

### Yapılacak
`docker-compose.prod.yml` dosyasını düzenle:

```yaml
services:
  db:
    # mevcut — değişmez

  redis:
    image: redis:7-alpine
    restart: always
    command: redis-server --appendonly yes --appendfsync everysec --requirepass ${REDIS_PASSWORD:?Set REDIS_PASSWORD in .env}
    volumes:
      - redis_data:/data
    healthcheck:
      test: ["CMD", "redis-cli", "-a", "${REDIS_PASSWORD}", "ping"]
      interval: 10s
      timeout: 5s
      retries: 5
    networks:
      - internal

  backend:
    # ... mevcut
    depends_on:
      db:
        condition: service_healthy
      redis:
        condition: service_healthy
    environment:
      # ... mevcut env'ler
      REDIS_HOST: redis
      REDIS_PORT: 6379
      REDIS_PASSWORD: ${REDIS_PASSWORD}
      REDIS_URL: redis://:${REDIS_PASSWORD}@redis:6379
      AI_PROVIDER: ${AI_PROVIDER:-openai}
      OPENAI_API_KEY: ${OPENAI_API_KEY:?Set OPENAI_API_KEY in .env}
      OPENAI_CHAT_MODEL: ${OPENAI_CHAT_MODEL:-gpt-4o-mini}
      OPENAI_EMBEDDING_MODEL: ${OPENAI_EMBEDDING_MODEL:-text-embedding-3-small}
      EMBEDDING_DIMENSION: ${EMBEDDING_DIMENSION:-1536}
      SMTP_HOST: ${SMTP_HOST:?Set SMTP_HOST in .env}
      SMTP_PORT: ${SMTP_PORT:-587}
      SMTP_USER: ${SMTP_USER}
      SMTP_PASS: ${SMTP_PASS}
      EMAIL_FROM: ${EMAIL_FROM:-noreply@${APP_DOMAIN}}
      SENTRY_DSN: ${SENTRY_DSN:-}
      STORAGE_PROVIDER: ${STORAGE_PROVIDER:-local}
      S3_ACCESS_KEY: ${S3_ACCESS_KEY:-}
      S3_SECRET_KEY: ${S3_SECRET_KEY:-}
      S3_BUCKET: ${S3_BUCKET:-}
      S3_ENDPOINT: ${S3_ENDPOINT:-}
      WHATSAPP_PHONE_NUMBER_ID: ${WHATSAPP_PHONE_NUMBER_ID:-}
      WHATSAPP_ACCESS_TOKEN: ${WHATSAPP_ACCESS_TOKEN:-}
      WHATSAPP_VERIFY_TOKEN: ${WHATSAPP_VERIFY_TOKEN:-}

  worker:
    build:
      context: .
      dockerfile: Dockerfile.backend
    restart: always
    command: node dist/workers/index.js
    depends_on:
      db:
        condition: service_healthy
      redis:
        condition: service_healthy
    environment:
      NODE_ENV: production
      DATABASE_URL: postgresql://${POSTGRES_USER:-postgres}:${POSTGRES_PASSWORD}@db:5432/${POSTGRES_DB:-neryth}?schema=public
      REDIS_URL: redis://:${REDIS_PASSWORD}@redis:6379
      AI_PROVIDER: ${AI_PROVIDER:-openai}
      OPENAI_API_KEY: ${OPENAI_API_KEY}
      UPLOAD_DIR: /app/uploads
    volumes:
      - uploads:/app/uploads
    networks:
      - internal

  frontend:
    # mevcut — değişmez

volumes:
  pgdata:
  redis_data:    # YENİ
  uploads:
  caddy_data:
  caddy_config:

networks:
  internal:
    driver: bridge
```

### Ek: Dockerfile.backend'de worker entrypoint
Worker ayrı container olarak koşacak. `Dockerfile.backend` mevcut `CMD ["node", "dist/index.js"]` kalır; worker override `command:` ile yapılır. Dockerfile değişmez.

### Doğrulama
```bash
# Config validate
docker compose -f docker-compose.prod.yml config

# Dry-run up (fake env ile)
docker compose -f docker-compose.prod.yml up -d db redis
docker compose -f docker-compose.prod.yml ps
# redis healthy olmalı

# Worker test (Redis'e bağlanmalı, pending job olmasa da crash etmemeli)
docker compose -f docker-compose.prod.yml logs worker | grep "Worker started"
```

### Rollback
Önceki `docker-compose.prod.yml`'yi git'ten restore et.

**Süre:** 1 saat

---

## ADIM 5/6 — A-11: Backblaze B2 Backup Script

### Mevcut durum
- `scripts/backup.sh` var (db dump + uploads tar) — sadece lokal diske.
- Off-site upload yok.

### Yapılacak
1. `scripts/backup.sh` dosyasının sonuna B2 upload bloğu ekle (alternatif: ayrı `backup-offsite.sh` ve backup.sh'dan çağır).
2. Script güncellemesi:

```bash
# scripts/backup.sh sonuna ekle

# === Off-site upload (Backblaze B2) ===
if [ -n "${B2_BUCKET:-}" ] && [ -n "${B2_ACCOUNT_ID:-}" ] && [ -n "${B2_APPLICATION_KEY:-}" ]; then
    echo "☁️  Uploading to Backblaze B2..."
    
    # GPG encryption (optional — if BACKUP_GPG_RECIPIENT set)
    if [ -n "${BACKUP_GPG_RECIPIENT:-}" ]; then
        gpg --yes --trust-model always --encrypt -r "${BACKUP_GPG_RECIPIENT}" \
            -o "${BACKUP_DIR}/db_${DATE}.dump.gpg" \
            "${BACKUP_DIR}/db_${DATE}.dump"
        UPLOAD_DB="${BACKUP_DIR}/db_${DATE}.dump.gpg"
        
        gpg --yes --trust-model always --encrypt -r "${BACKUP_GPG_RECIPIENT}" \
            -o "${BACKUP_DIR}/uploads_${DATE}.tar.gz.gpg" \
            "${BACKUP_DIR}/uploads_${DATE}.tar.gz"
        UPLOAD_UPLOADS="${BACKUP_DIR}/uploads_${DATE}.tar.gz.gpg"
    else
        UPLOAD_DB="${BACKUP_DIR}/db_${DATE}.dump"
        UPLOAD_UPLOADS="${BACKUP_DIR}/uploads_${DATE}.tar.gz"
    fi
    
    # rclone config: [b2-backup] type=b2 account=... key=...
    rclone copy "${UPLOAD_DB}" "b2-backup:${B2_BUCKET}/db/" --progress
    rclone copy "${UPLOAD_UPLOADS}" "b2-backup:${B2_BUCKET}/uploads/" --progress
    
    # B2 lifecycle policy retention ayrı yapılandırılır (90 gün tut)
    echo "✅ Off-site backup complete: b2://${B2_BUCKET}/"
else
    echo "⚠️  B2 env vars not set — skipping off-site upload"
fi
```

3. `scripts/restore-offsite.sh` yeni dosya — B2'dan indirip restore:
```bash
#!/bin/bash
# Usage: ./scripts/restore-offsite.sh 20260423_030000
set -euo pipefail
DATE=$1
rclone copy "b2-backup:${B2_BUCKET}/db/db_${DATE}.dump" /tmp/
rclone copy "b2-backup:${B2_BUCKET}/uploads/uploads_${DATE}.tar.gz" /tmp/
./scripts/restore.sh "/tmp/db_${DATE}.dump"
```

4. B2 bucket kurulumu (manuel, docümanda):
   - Backblaze hesabı aç
   - `neryth-prod-backups` bucket yarat (private, encryption enabled)
   - Application key yarat (`writeBucket` scope)
   - Lifecycle rule: 90 gün sonra archive, 365 gün sonra delete
   - `~/.config/rclone/rclone.conf` config ekle
   - Test: `rclone ls b2-backup:neryth-prod-backups`

5. Dockerfile (gerekli değil — backup script host'ta çalışır, rclone host'a kurulur):
```bash
# Host setup
curl https://rclone.org/install.sh | sudo bash
# veya apt install rclone
```

### Doğrulama
```bash
# Manuel backup + upload
./scripts/backup.sh
# B2'da dosyalar var mı?
rclone ls b2-backup:neryth-prod-backups/db/
# Restore drill
./scripts/restore-offsite.sh 20260423_030000
# DB verisi geri geldi mi?
```

### Rollback
B2 env vars boş bırak → script skip eder, eski davranışa döner.

**Süre:** 2 saat + manuel B2 setup 30 dk

---

## ADIM 6/6 — B-14: .env.production.example Genişletme

### Mevcut durum (doğrulandı)
- `.env.production.example` sadece 18 satır, 3 REQUIRED.
- Eksikler: Redis, OpenAI, SMTP, S3/B2, WhatsApp, Sentry, CORS, vs.

### Yapılacak
`.env.production.example` dosyasını bu içerikle DEĞİŞTİR:

```bash
# ════════════════════════════════════════════════
# Neryth CMMS — Production Environment
# Copy to .env and fill in before `docker compose up`
# ════════════════════════════════════════════════

# ========== CORE (ZORUNLU) ==========
APP_DOMAIN=neryth.com
POSTGRES_PASSWORD=   # openssl rand -base64 32
JWT_SECRET=          # openssl rand -hex 32 (min 32 karakter)
REDIS_PASSWORD=      # openssl rand -base64 32

# ========== DB (OPSİYONEL — default var) ==========
POSTGRES_DB=neryth
POSTGRES_USER=postgres
# DATABASE_URL otomatik kurulur docker-compose'da

# ========== AUTH ==========
JWT_EXPIRES_IN=15m
JWT_REFRESH_EXPIRES_IN=7d
BCRYPT_ROUNDS=12

# ========== CORS & URL ==========
ALLOWED_ORIGINS=https://neryth.com,https://*.neryth.com
FRONTEND_URL=https://neryth.com
CORS_CREDENTIALS=true

# ========== AI (OpenAI Primary) ==========
AI_PROVIDER=openai
OPENAI_API_KEY=     # https://platform.openai.com/api-keys
OPENAI_CHAT_MODEL=gpt-4o-mini
OPENAI_EMBEDDING_MODEL=text-embedding-3-small
EMBEDDING_DIMENSION=1536
AI_MAX_TOKENS=2000
AI_TEMPERATURE=0.7
AI_RATE_LIMIT_PER_MINUTE=500

# Ollama fallback (opsiyonel)
# OLLAMA_BASE_URL=http://ollama:11434
# OLLAMA_CHAT_MODEL=llama3.3:8b
# OLLAMA_EMBEDDING_MODEL=qwen3-embedding:8b

# Anthropic alternatif (opsiyonel)
# ANTHROPIC_API_KEY=

# ========== EMAIL (SMTP) ==========
SMTP_HOST=smtp.sendgrid.net
SMTP_PORT=587
SMTP_SECURE=false
SMTP_USER=apikey
SMTP_PASS=           # SendGrid/Postmark/SES API key
EMAIL_FROM=noreply@neryth.com
EMAIL_FROM_NAME=Neryth CMMS
EMAIL_REPLY_TO=support@neryth.com

# ========== STORAGE (Uploads) ==========
STORAGE_PROVIDER=local   # local | s3 | b2
MAX_FILE_SIZE_MB=52
# S3/B2 (STORAGE_PROVIDER=s3 veya b2 ise)
# S3_ACCESS_KEY=
# S3_SECRET_KEY=
# S3_BUCKET=
# S3_ENDPOINT=          # B2: https://s3.us-west-002.backblazeb2.com
# S3_REGION=us-west-002

# ========== BACKUP (Backblaze B2) ==========
B2_BUCKET=neryth-prod-backups
B2_ACCOUNT_ID=       # Backblaze account key ID
B2_APPLICATION_KEY=  # Backblaze application key
BACKUP_GPG_RECIPIENT=   # opsiyonel, GPG encryption için email
BACKUP_RETAIN_DAYS=30

# ========== WHATSAPP BUSINESS ==========
WHATSAPP_PHONE_NUMBER_ID=    # Meta Business app
WHATSAPP_ACCESS_TOKEN=        # Permanent token
WHATSAPP_VERIFY_TOKEN=        # Webhook verify (custom string)
WHATSAPP_BUSINESS_ACCOUNT_ID=

# ========== MONITORING ==========
SENTRY_DSN=           # https://sentry.io
LOG_LEVEL=info        # error | warn | info | debug
LOG_TO_FILE=true

# ========== TLS / CADDY ==========
ACME_EMAIL=admin@neryth.com
DNS_PROVIDER=cloudflare
DNS_API_TOKEN=        # Cloudflare API token (zone edit)

# ========== RATE LIMIT ==========
RATE_LIMIT_WINDOW_MS=900000         # 15 dk
RATE_LIMIT_MAX_GENERAL=500
RATE_LIMIT_MAX_AUTH=20
RATE_LIMIT_MAX_SENSITIVE=5

# ========== FEATURE FLAGS (opsiyonel) ==========
FEATURE_WHATSAPP=true
FEATURE_AI_CHAT=true
FEATURE_PREDICTIVE=true
FEATURE_OFFLINE_SYNC=true

# ========== WORKER TUNING ==========
WORKER_DOCUMENT_CONCURRENCY=3
WORKER_EMAIL_CONCURRENCY=5
WORKER_PDF_CONCURRENCY=2
WORKER_PREDICTION_CONCURRENCY=2
```

### Doğrulama
```bash
# .env'e kopyala, gerekli değerleri doldur
cp .env.production.example .env
vim .env

# Config validate
docker compose -f docker-compose.prod.yml config > /dev/null && echo "OK"

# Backend boot check (yerel test için .env.development kullanabilirsin)
cd backend && node -e "require('./src/config/index.ts')"
# Hata: "Missing required env: X" → o var'ı doldur
```

### Rollback
Eski `.env.production.example`'yi git'ten restore et (ama env'leri manuel yönetmek zorlaşır).

**Süre:** 30 dk

---

## Tüm Adımların Doğrulama Matrisi

| Adım | Komut | Beklenen |
|------|-------|----------|
| A-03 | `docker compose exec db psql -c "\dx vector"` | `vector` listelenir |
| B-11 | `npx prisma migrate status` | Pending migration yok |
| B-11 | `cd backend && npx tsc --noEmit` | 0 hata (ON_HOLD artık enum'da) |
| A-02 | `curl -X POST /api/ai/chat -d '{...}'` | 200 + yanıt + AiCostLog kaydı |
| A-01 | `docker compose -f ...prod.yml config` | 0 hata, redis + worker listelenir |
| A-01 | `docker compose up -d redis` | healthy |
| A-11 | `rclone ls b2-backup:neryth-prod-backups/` | Dosyalar listelenir |
| B-14 | `.env dolu + docker compose up dry-run` | Hiçbir env ":?Set X" hatası vermez |

---

## Faz 1 Sonu Quality Gate (A4 benzeri)

Hepsi ✅ olmalı canlıya çıkışa önce:

- [ ] Yeni migration dosyaları git'e eklendi, diff review edildi
- [ ] Prisma client generate edildi, TS hataları 0
- [ ] `docker-compose.prod.yml` config validate geçti
- [ ] `redis` + `worker` servisleri compose'da healthcheck'li çalışıyor
- [ ] Backup script B2'ya başarılı upload yaptı
- [ ] Restore drill başarılı (fresh DB'ye yedekten geri dönüş)
- [ ] `.env.production.example` tam, örnekle deploy edilebilir
- [ ] OpenAI API key ile lokal chat testi çalıştı
- [ ] AI cost log tablosunda kayıt oluştu (tenant-scoped)

---

## Git Stratejisi

Tüm Faz 1 değişiklikleri tek feature branch'te:
```bash
git checkout -b feat/phase1-infrastructure
# ... adımlar uygulanır, her adım ayrı commit
# A-03
git add backend/prisma/migrations/20260423000000_add_pgvector_extension
git commit -m "feat(db): add pgvector extension migration (A-03)"

# B-11
git add backend/prisma/schema.prisma backend/prisma/migrations/
git commit -m "feat(db): add User.phone + WorkOrderStatus.ON_HOLD (B-11)"

# A-02
git add backend/src/config/aiConfig.ts backend/src/services/ai/
git commit -m "feat(ai): switch to OpenAI primary + cost tracking (A-02)"

# A-01
git add docker-compose.prod.yml
git commit -m "feat(infra): add Redis + worker services to prod compose (A-01)"

# A-11
git add scripts/backup.sh scripts/restore-offsite.sh
git commit -m "feat(backup): Backblaze B2 off-site upload (A-11)"

# B-14
git add .env.production.example
git commit -m "feat(infra): expand production env template (B-14)"
```

PR açılır → fixer_control review → merge main → staging deploy → smoke test → prod deploy.

---

## Zamanlama

| Saat | Adım |
|------|------|
| 0:00-0:15 | A-03 pgvector migration |
| 0:15-0:45 | B-11 User.phone + ON_HOLD migration |
| 0:45-2:15 | A-02 OpenAI config + cost tracking |
| 2:15-3:15 | A-01 docker-compose.prod.yml Redis + worker |
| 3:15-5:15 | A-11 Backblaze B2 backup script |
| 5:15-5:45 | B-14 .env.production.example |
| 5:45-7:00 | Quality gate, full stack test, commit/push |

**Toplam:** 7 saat (breaks dahil)

---

> Bu plan onaylanırsa Faz 1 uygulamasına başlanır. Her adım sonrası ara rapor verilir, sorun çıkarsa durulur.
