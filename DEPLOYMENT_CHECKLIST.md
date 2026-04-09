# V6 Deployment Checklist — Neryth CMMS

**Target:** Production deployment of V6 multi-sector + AI/RAG features
**Prepared:** 2026-04-09

---

## Pre-Deployment

### Database
- [ ] Backup current production database (full dump)
- [ ] Run `prisma migrate deploy` in staging first
- [ ] Verify new tables created: `checklist_templates`, `checklist_responses`, `sla_configs`, `work_order_sla`, `pm_thresholds`, `work_order_audit`, `notification_preferences`, `external_integrations`, `external_wo_mappings`, `document_embeddings`, `rag_conversations`, `reports`
- [ ] Verify new enums: `Sector` (15 values), `ChatbotType` (3 values), updated `UserRole` (6 values)
- [ ] Enable pgvector extension: `CREATE EXTENSION IF NOT EXISTS vector;`
- [ ] Create IVFFlat index on embeddings: `CREATE INDEX idx_embeddings_vector ON document_embeddings USING ivfflat(embedding vector_cosine_ops);`
- [ ] Verify `Facility.sector` column added with DEFAULT value
- [ ] Verify `WorkOrder` cost fields (laborCost, otherCost, partsSubtotal, totalCost, approvedById, approvedAt)

### Data Migration
- [ ] Migrate existing `SYSTEM_ADMIN` users to `ADMIN` role
- [ ] Migrate existing `PERSONNEL` users to `TECHNICIAN` role
- [ ] Set `sector = 'DEFAULT'` for all existing facilities (or `MARITIME` if maritime-only deployment)
- [ ] Verify no data loss: compare row counts before/after migration

### Ollama (AI/RAG)
- [ ] Ollama service running at configured URL (`OLLAMA_BASE_URL`)
- [ ] Pull embedding model: `ollama pull qwen3-embedding:8b`
- [ ] Pull chat model: `ollama pull llama3.3:8b`
- [ ] Verify: `curl http://ollama:11434/api/tags` returns model list
- [ ] Test embedding: POST to `/api/embed` returns 1024-dim vector
- [ ] Fallback verified: if Ollama down, system returns mock responses gracefully

### Environment Variables
- [ ] `DATABASE_URL` — PostgreSQL connection with pgvector support
- [ ] `OLLAMA_BASE_URL` — Ollama service URL (default: `http://localhost:11434`)
- [ ] `OLLAMA_EMBEDDING_MODEL` — Embedding model name (default: `qwen3-embedding:8b`)
- [ ] `OLLAMA_CHAT_MODEL` — Chat model name (default: `llama3.3:8b`)
- [ ] Existing vars unchanged: JWT_SECRET, SMTP_*, S3_*, APP_URL, etc.

### Build
- [ ] Backend: `cd backend && npx tsc --noEmit` → 0 errors
- [ ] Frontend: `cd frontend && npx tsc --noEmit && npm run build` → 0 errors
- [ ] Prisma: `npx prisma generate` → success

---

## Deployment Steps

### 1. Database Migration
```bash
cd backend
npx prisma migrate deploy
```

### 2. pgvector Setup
```sql
-- Run in PostgreSQL console
CREATE EXTENSION IF NOT EXISTS vector;

-- After data exists:
CREATE INDEX IF NOT EXISTS idx_embeddings_vector
  ON document_embeddings USING ivfflat(embedding vector_cosine_ops)
  WITH (lists = 100);
```

### 3. Role Migration
```sql
-- Map old roles to new
UPDATE users SET role = 'ADMIN' WHERE role = 'SYSTEM_ADMIN';
UPDATE users SET role = 'TECHNICIAN' WHERE role = 'PERSONNEL';
```

### 4. Deploy Backend
```bash
cd backend
npm run build
# Restart service (pm2, systemd, Docker, etc.)
```

### 5. Deploy Frontend
```bash
cd frontend
npm run build
# Deploy dist/ to CDN/web server
```

### 6. Ollama Models
```bash
# On Ollama server
ollama pull qwen3-embedding:8b
ollama pull llama3.3:8b
```

### 7. Cache Invalidation
```bash
# Clear in-memory caches (restart backend)
# Clear Redis if used
```

---

## Post-Deployment Verification

### Smoke Tests
- [ ] Login as existing user → dashboard loads
- [ ] Create new facility with sector selection
- [ ] Create work order → assign → complete
- [ ] Open AI chat → sends message → receives response (or graceful fallback)
- [ ] Generate report → download CSV
- [ ] Switch between facilities → context updates

### Health Checks
- [ ] `GET /api/health` → `{ status: "ok" }`
- [ ] `GET /api/health/ready` → `{ status: "ready" }`
- [ ] `GET /api/ai/status` → `{ available: true/false }`

### Monitoring
- [ ] Sentry error tracking active
- [ ] API response times normal (P95 < 500ms)
- [ ] Database connection pool healthy
- [ ] Ollama service responsive (if AI enabled)
- [ ] No increase in error rate vs pre-deployment baseline

---

## Rollback Plan

### If Critical Issues Found

**Step 1: Revert Frontend**
```bash
# Deploy previous frontend build
```

**Step 2: Revert Backend**
```bash
# Deploy previous backend version
# Do NOT revert database yet
```

**Step 3: If Database Rollback Needed**
```bash
# Restore from pre-deployment backup
# WARNING: This loses all data created since deployment
npx prisma migrate resolve --rolled-back <migration_name>
```

### Non-Critical Issues
- Log issue in issue tracker
- Fix in follow-up release
- No rollback needed

---

## Feature Flags

V6 features can be gradually enabled per facility:

| Feature | Default | Can Disable |
|---------|---------|-------------|
| Sector-based terminology | ON (per facility sector) | Change sector to DEFAULT |
| 6-role RBAC | ON (all tenants) | No — core change |
| AI Chatbots | ON | Disable Ollama env var |
| Predictive AI | ON | Results return "insufficient data" until populated |
| SLA tracking | ON per sector | Remove SLA from sector preset |
| Checklist builder | ON per sector | Remove CHECKLIST from preset |
| External API | ON (API key required) | Don't create API keys |
| Incoming webhooks | ON (secret required) | Don't register integrations |

---

## Contacts

- **Project Owner:** Kaan (Turkish QA, ship decision)
- **AI/RAG:** Verify Ollama deployment + model availability
- **Database:** Verify pgvector extension + migration success
- **Frontend:** Verify PWA cache invalidation + service worker update
