# Neryth System Knowledge Base (system_kb) — Mimari ve Implementasyon Planı

**Tarih:** 2026-05-04
**Durum:** Plan onaylı, içerik üretimi başladı
**İlgili agent'lar:** A1 (analyst, spec), A7 (neryth_ai, embedding+RAG), A2 (neryth_fixer, service wiring), A4 (fixer_control, kalite gate)

---

## 1. Amaç

Kullanıcının yüklediği manualler RAG'de boş döndüğünde **Neryth'in kendi kullanım kılavuzunu** asistanın retrieve edebileceği ikinci bir bilgi tabanı olarak yerleştirmek.

Üç asistan (Help / Manual / Maintenance) bu KB'den fallback yapabilir. Multi-tenant izolasyon **bozulmaz**: system_kb herkese açık (tenant-agnostic), kullanıcı manualleri tenant-scoped kalır.

## 2. Mimari Karar — Ayrı Namespace + Sıralı Arama

```
İstek geldi
  │
  ▼
[A] Tenant-scoped retrieve  → DocumentChunk WHERE companyId=X AND facilityId=Y
  │
  ├── Sonuç ≥ topK ve relevance ≥ 0.72 → LLM'e ver, dön
  │
  └── Sonuç boş veya zayıf
        │
        ▼
      [B] System KB retrieve → SystemKbChunk WHERE lang=user.lang
        │
        ├── Sonuç var → LLM'e ver, "Neryth Sistem Kılavuzu" kaynak etiketiyle dön
        │
        └── Sonuç yok → "Bu konu hakkında manualinizde ve sistem kılavuzunda bilgi bulamadım"
```

**Neden ayrı tablo:**
- Tenant tablosuna karışmaz, multi-tenant filter zorunluluğunu bozmaz
- Versiyon yönetimi bağımsız (Neryth release'leri ile sync edilir)
- Embedding pipeline'ı bir defa çalışır, tenant başına tekrarlanmaz
- Cross-tenant data leak riski sıfır (zaten ortak veri)

**Neden sıralı, paralel değil:**
- Kullanıcı kendi manualinden cevap istiyorsa onu önceliklendirmeli (saha bilgisi > genel kılavuz)
- Token tasarrufu: çoğu sorguda system_kb'ye gerek kalmaz
- Daha sağlıklı kaynak etiketleme ("Şirket manualinizden:" vs "Neryth Kılavuzu'ndan:")

## 3. Veri Modeli

### 3.1 Yeni Prisma modeli

```prisma
model SystemKbDocument {
  id          String   @id @default(uuid())
  slug        String   @unique          // "facility-onboarding", "wo-lifecycle"
  title       String
  part        SystemKbPart                 // SYSTEM | SECTOR | BEST_PRACTICE | TROUBLESHOOTING
  sectorTag   String?                      // "MARITIME", "MANUFACTURING" — sadece SECTOR part'ı için
  version     String                       // "4.0.0" — Neryth release'iyle sync
  createdAt   DateTime @default(now())
  updatedAt   DateTime @updatedAt
  chunks      SystemKbChunk[]
}

model SystemKbChunk {
  id          String   @id @default(uuid())
  documentId  String
  document    SystemKbDocument @relation(fields: [documentId], references: [id], onDelete: Cascade)
  lang        String                       // "tr" | "en" | "es" | "zh" | "de" | "ru"
  ordinal     Int                          // doküman içi sıra
  heading     String                       // chunk başlığı (H2/H3)
  content     String   @db.Text
  embedding   Unsupported("vector(4096)")? // pgvector, Qwen3-Embedding-8B = 4096 dim
  tokens      Int                          // ingestion sırasında ölçülür
  createdAt   DateTime @default(now())

  @@index([lang])
  @@index([documentId, lang, ordinal])
}

enum SystemKbPart {
  SYSTEM
  SECTOR
  BEST_PRACTICE
  TROUBLESHOOTING
}
```

### 3.2 pgvector index

```sql
CREATE INDEX system_kb_chunk_embedding_idx
  ON "SystemKbChunk"
  USING hnsw (embedding vector_cosine_ops);
```

HNSW seçildi (IVFFlat değil) — system_kb satır sayısı küçük (<10k chunk), HNSW'nin recall'i daha iyi ve insert maliyeti kabul edilebilir.

## 4. İçerik Yapısı (Markdown → Chunk)

### 4.1 Dosya layout

```
backend/
  src/
    services/
      ai/
        systemKb/
          ingest.ts              # Markdown → DB ingestion
          retrieve.ts            # Sequential fallback retrieval
          translate.ts           # TR → diğer diller (LLM-based)
content/
  system_kb/
    tr/
      part-1-system/
        00-welcome.md
        01-first-setup.md
        02-ui-tour.md
        03-roles-permissions.md
        04-facility-management.md
        05-team-personnel.md
        06-fleet-sites.md
        07-work-order-lifecycle.md
        08-preventive-maintenance.md
        09-checklist-builder.md
        10-sla-escalation.md
        11-inventory-bom.md
        12-running-hours.md
        13-certificates-surveys.md
        14-manuals-documents.md
        15-ai-assistants.md
        16-reports-analytics.md
        17-notifications.md
        18-mobile-usage.md
        19-settings-preferences.md
      part-2-sectors/
        20-default.md
        21-maritime.md
        22-aviation.md
        23-manufacturing.md
        24-facility-management.md
        25-transportation.md
        26-energy.md
        27-telecommunications.md
        28-agriculture.md
        29-construction.md
        30-water-wastewater.md
      part-3-best-practices/
        31-cmms-maturity.md
        32-pm-strategy.md
        33-risk-based-maintenance.md
        34-predictive-fundamentals.md
        35-kpis.md
        36-team-effectiveness.md
        37-documentation-discipline.md
      part-4-troubleshooting/
        38-login-account.md
        39-performance.md
        40-ai-assistant.md
        41-notifications-issues.md
        42-data-import-export.md
        43-common-errors.md
    en/  # auto-translated from tr/
    es/
    zh/
    de/
    ru/
```

### 4.2 Chunk stratejisi

- Her markdown dosyası 1 `SystemKbDocument` kaydı.
- Her **H2 başlığı** bir `SystemKbChunk`. Çok uzun H2 (>800 token) varsa H3 seviyesine düşülür.
- Hedef chunk boyutu: 300-600 token. <100 token chunk'lar bir önceki ile birleştirilir.
- Heading her chunk'ın content alanına dahil edilir — embedding kalitesi artar, retrieval'da kontekst korunur.

## 5. Embedding Pipeline

### 5.1 Ingestion script (`backend/src/services/ai/systemKb/ingest.ts`)

```ts
// Pseudocode
for each lang in [tr, en, es, zh, de, ru]:
  for each .md file in content/system_kb/{lang}/**/*.md:
    parse frontmatter (slug, title, part, sectorTag, version)
    upsert SystemKbDocument
    chunk markdown by H2 (fallback H3)
    for each chunk:
      embedding = ollama.embed("qwen3-embedding-8b", chunk.content)
      upsert SystemKbChunk (documentId, lang, ordinal, heading, content, embedding, tokens)
```

CLI: `npm run kb:ingest -- --lang tr` (tek dil) veya `npm run kb:ingest -- --all`.

Idempotent: doküman slug+lang+ordinal kombinasyonu unique key. Re-run güvenli.

### 5.2 Translation pipeline (`backend/src/services/ai/systemKb/translate.ts`)

TR master, diğer 5 dil otomatik çeviri:

```
content/system_kb/tr/**/*.md
  └── Llama 3.3 8B ile çeviri (terminology lock list ile)
       └── content/system_kb/{lang}/**/*.md
            └── ingest pipeline tekrar çalışır
```

**Terminology lock list** (`content/system_kb/_glossary.json`):
- "Tesis" → en: "Facility", de: "Anlage", ru: "Объект", ...
- "İş Emri" → en: "Work Order", de: "Arbeitsauftrag", ru: "Наряд-заказ", ...
- Brand isimleri çevrilmez: "Neryth", "Ollama", "pgvector"

CLI: `npm run kb:translate -- --from tr --to en` (tek hedef) veya `--to all`.

Çeviri sonrası **manuel review** önerilir, özellikle TR→ZH ve TR→AR. v1'de auto-publish, hata olursa düzelt.

## 6. Retrieval Service Entegrasyonu

`backend/src/services/ai/chatService.ts` (varolan) güncellemesi:

```ts
async function retrieveContext(query, user) {
  // [A] Tenant-scoped retrieval (mevcut akış)
  const userResults = await retrieveTenantManuals({
    query, companyId: user.companyId, facilityId: user.facilityId, topK: 5
  })

  if (userResults.length >= 3 && userResults[0].score >= 0.72) {
    return { source: 'user_manual', chunks: userResults }
  }

  // [B] System KB fallback
  const systemResults = await retrieveSystemKb({
    query, lang: user.lang ?? 'tr', topK: 5
  })

  if (systemResults.length > 0) {
    return { source: 'system_kb', chunks: systemResults, fallback: true }
  }

  return { source: 'none', chunks: [] }
}
```

LLM prompt template'ine kaynak etiketi eklenir:
- `source: user_manual` → "Şirket manualinize göre: ..."
- `source: system_kb` → "Neryth kullanım kılavuzuna göre: ..."
- `source: none` → "Bu konuda elimde bilgi yok, ekip lideriyle görüşmenizi öneririm."

## 7. RBAC ve Multi-Tenant Güvenlik

system_kb herkese açık ama yine de:
- Endpoint `/api/ai/chat` — authenticated user gerekir
- Rate limit: kullanıcı başına 30 chat/dakika
- Audit log: hangi kullanıcı hangi sorguda system_kb fallback'e düştü (UX iyileştirme metrikleri için)
- system_kb içeriği **deniz aşırı tenant-specific bilgi içermemeli** (örnek tenant adı, gerçek facility, gerçek personel — yok)

A3 (cybersec) reviewi: prompt injection denemeleri için system_kb içeriğinin de sanitize edilmesi (HTML strip, kod bloğu format koruma).

## 8. UI Etkisi (Frontend)

`frontend/src/components/chat/ChatMessage.tsx`:
- Yeni `source` badge: "Şirket Manuali" (cyan), "Neryth Kılavuzu" (gri), "Bilinmiyor" (turuncu)
- Tıklanırsa kaynak chunk başlığı + dosya slug'ı modal'da gösterilir
- Kullanıcı "bu cevap işime yaramadı" feedback verirse, source bilgisi feedback payload'una eklenir

`frontend/src/i18n/locales/{lang}.json`:
- `chat.source.userManual`
- `chat.source.systemKb`
- `chat.source.none`
- `chat.fallbackNotice` — "Manualinizde bulamadığım için Neryth genel kılavuzundan cevap veriyorum"

## 9. Çeviri Roadmap'i (Pragmatik Sıralama)

| Aşama | Diller | Yaklaşım | Tahmin |
|---|---|---|---|
| **A0** | TR (master) | Manuel yazım (bu sprint) | ✅ tamam — `NERYTH_SYSTEM_KB_TR.md` |
| **A1** | EN | LLM çeviri + Kaan/co-founder review | 2-3 saat (script + review) |
| **A2** | DE, ES | LLM çeviri + spot review | 2 saat (script çalıştır) |
| **A3** | RU, ZH | LLM çeviri + minimum review | 2 saat |
| **A4** (post-beta) | AR, FR, JA, KO, PT | i18n S1'de kapatılmıştı, geri açılırsa | Defer |

EN için tek başına ayrı manuel yazım önerilmez — TR master üzerinden Llama 3.3 8B ile glossary-aware translation pipeline çıktısı %90+ kaliteli olur, geri kalan %10 manual polish.

## 10. Faz Faz Implementasyon

### Faz 1 — İçerik (sandbox kapalı, lokal yazım) [BU SPRINT]
- ✅ Plan dosyası
- 🔄 NERYTH_SYSTEM_KB_TR.md (44 bölüm full)
- ⏭ Markdown'ı parça parça `content/system_kb/tr/` altına böl

### Faz 2 — Schema + Migration (sandbox açık)
- Prisma `SystemKbDocument`, `SystemKbChunk` modelleri
- `prisma migrate dev --name system_kb`
- pgvector HNSW index migration

### Faz 3 — Ingestion Pipeline
- `ingest.ts` markdown parser + chunker
- Frontmatter şeması
- npm script `kb:ingest`
- TR ingestion full run, smoke test

### Faz 4 — Retrieval + Service Wiring
- `retrieve.ts` system_kb arama
- `chatService.ts` sıralı fallback entegrasyonu
- Source labeling LLM prompt'ta

### Faz 5 — UI Polish
- ChatMessage source badge
- Fallback notice translation key'leri
- Feedback payload'ına source ekleme

### Faz 6 — Translation Pipeline
- `translate.ts` Llama 3.3 + glossary
- EN, DE, ES, RU, ZH üretim
- Spot review ve düzeltme

### Faz 7 — Quality Gate (A4 + A5)
- Multi-tenant izolasyon test
- Fallback mantık testleri (boş tenant manual durumu)
- Cross-language retrieval testi (kullanıcı EN sordu, TR system_kb hit oldu mu?)
- Performance: retrieve <300ms p95
- Token kullanım metriği

### Faz 8 — Production Deploy
- TR ingestion prod DB
- EN ingestion prod DB
- Feature flag ile aşamalı açma
- Monitor: fallback rate, "none" rate, kullanıcı satisfaction feedback

## 11. Kalite Metrikleri

- **Coverage:** İlk 100 user query'sinin kaç tanesi system_kb'den cevap aldı?
- **Fallback rate:** Toplam sorguların %X'i system_kb'ye düştü → bu oran düşük olmalı (<%30) ama "none" oranından çok yüksek olmalı (kullanıcı manualleri her şeyi kapsamıyor demek)
- **Relevance threshold:** 0.72 başlangıç, A/B ile optimize edilir
- **Translation drift:** TR vs EN aynı sorguda aynı doküman dönüyor mu? (cross-lingual retrieval testi)

## 12. Risk Listesi

| Risk | Etki | Mitigation |
|---|---|---|
| pgvector HNSW yavaş tek başına | Retrieval >500ms | TR ingestion sonrası EXPLAIN ANALYZE, gerekirse IVFFlat'e dön |
| Çeviri kalitesi düşük (özellikle ZH) | Yanlış cevap | Glossary lock + manuel review + feedback button |
| Sürüm uyumsuzluğu (sistem değişti, KB güncellenmedi) | Eski bilgi | Doküman frontmatter'ında `version` alanı, mismatch'i dashboard'da uyar |
| Prompt injection system_kb içinden | Asistan zehirlenir | İçerik review, HTML/script strip ingestion sırasında |
| Token maliyeti (LLM çeviri × 5 dil × 100 sayfa) | Tek seferlik ~$50-100 | Local Llama 3.3 8B kullan, bedava |

## 13. Sonraki Adımlar

1. **Bu turn'da:** `NERYTH_SYSTEM_KB_TR.md` master içerik üretimi (44 bölüm)
2. **Sandbox açıldığında:**
   - Prisma migration
   - Markdown'ları `content/system_kb/tr/` altına böl
   - Ingestion pipeline yaz
   - Test
3. **Translation aşaması:**
   - Glossary dosyası finalize
   - Translate script
   - 5 dil + ingestion
4. **Production deploy:**
   - Feature flag
   - Smoke + monitor

---

**Bu plan dosyası:** Kaan onayı bekliyor, onaylanırsa implementasyon faz 2'den devam eder.
