# Neryth AI CoPilot — Feature Specification

**Version:** 1.0
**Date:** 2026-04-06
**Author:** Kaan Tufan
**Status:** Draft — Awaiting Review

---

## 1. Vision

Denizcilik bakım ekipleri, OEM manuallerini, şirket prosedürlerini ve geçmiş iş emirlerini kullanarak bakım kararları alır. Bugün bu bilgiler PDF'lerde, dosyalarda ve kişilerin kafasında dağınık halde. Neryth AI CoPilot, tüm bu bilgiyi tek bir AI asistan üzerinden erişilebilir hale getirir.

**Hedef:** Teknisyenin "bu pompanın bakım prosedürü ne?" sorusuna, şirketin kendi manuallerinden ve geçmiş iş emirlerinden öğrenerek 10 saniye içinde cevap veren bir AI asistan.

**İlham:** MaintainX CoPilot — OEM manuallerinden ve iş emri geçmişinden bilgi çeken AI asistan.

---

## 2. Phased Implementation Plan

### Phase A — RAG Foundation (MVP) — ~2 hafta
- Manuel/döküman yükleme ve chunking pipeline
- pgvector ile embedding storage (tenant-isolated)
- Text-based Q&A chat interface
- Temel context: yüklenen manuallerden cevap verme

### Phase B — Work Context Integration — ~2 hafta
- Geçmiş iş emirleri ve bakım kayıtlarından context
- Facility/System/Part bazlı akıllı context assembly
- Önceden hazır SSS (pre-populated FAQs)
- Chat history ve conversation management

### Phase C — Advanced CoPilot — ~3 hafta
- Sesle soru sorma (Web Speech API → text → RAG)
- Fotoğraf gönderme ve analizi (multimodal LLM)
- Proaktif bakım önerileri (running hours + patterns)
- İş emri otomatik oluşturma önerisi
- Inline CoPilot (bakım ve iş emri sayfalarında side panel)

---

## 3. Architecture

### 3.1 High-Level Flow

```
┌─────────────────────────────────────────────────────────┐
│  FRONTEND                                               │
│  ┌─────────────┐  ┌──────────────┐  ┌───────────────┐  │
│  │ CoPilot Page│  │ Inline Chat  │  │ Voice Input   │  │
│  │ (full page) │  │ (side panel) │  │ (Web Speech)  │  │
│  └──────┬──────┘  └──────┬───────┘  └───────┬───────┘  │
│         └────────────────┼──────────────────┘           │
│                          │                              │
│                    POST /v1/ai/ask                       │
└──────────────────────────┼──────────────────────────────┘
                           │
┌──────────────────────────▼──────────────────────────────┐
│  BACKEND — AI CoPilot Service                           │
│                                                         │
│  1. Auth + Tenant Isolation (existing middleware)        │
│  2. Rate Limit Check (per-tenant token budget)          │
│  3. Context Assembly                                    │
│     ├── Vector search (pgvector) → relevant chunks      │
│     ├── DB query → maintenance records, work orders     │
│     └── User context → facility, system, part           │
│  4. Prompt Construction                                 │
│     ├── System prompt (maritime maintenance expert)      │
│     ├── Retrieved chunks (RAG context)                  │
│     └── User question                                   │
│  5. LLM Call (streaming)                                │
│  6. Response + Source Citations                          │
│  7. Usage Logging                                       │
└─────────────────────────────────────────────────────────┘
```

### 3.2 Document Ingestion Pipeline

```
Upload (PDF/DOCX)
    │
    ▼
StorageService (S3/local) — mevcut altyapı
    │
    ▼
Job Queue (pg-boss) — async processing
    │
    ├── PDF → text extraction (pdf-parse)
    ├── DOCX → text extraction (mammoth)
    └── Split into chunks (1000 token, 200 overlap)
           │
           ▼
    Embedding API (text-embedding-3-small)
           │
           ▼
    pgvector storage (tenant-scoped)
    ┌─────────────────────────────────────┐
    │  DocumentChunk                       │
    │  ├── id                              │
    │  ├── companyId (tenant isolation)    │
    │  ├── documentId (source reference)   │
    │  ├── content (raw text)              │
    │  ├── embedding vector(1536)          │
    │  ├── metadata (page, section, etc.)  │
    │  └── chunkIndex                      │
    └─────────────────────────────────────┘
```

### 3.3 Query Flow (RAG)

```
User: "Bu pompa için yağ değişim prosedürü nedir?"
    │
    ▼
1. Embed query → vector(1536)
    │
    ▼
2. pgvector similarity search
   WHERE companyId = :tenantId     ← tenant isolation
   AND (facilityId = :ctx OR facilityId IS NULL)
   ORDER BY embedding <=> :query_vec
   LIMIT 5
    │
    ▼
3. Retrieve top-k chunks + metadata
    │
    ▼
4. Assemble prompt:
   ┌──────────────────────────────────────┐
   │ SYSTEM: You are a maritime           │
   │ maintenance expert. Answer based on  │
   │ the provided manual excerpts and     │
   │ maintenance history. Always cite     │
   │ your sources.                        │
   │                                      │
   │ CONTEXT:                             │
   │ [Manual chunk 1 - Source: XYZ.pdf]   │
   │ [Manual chunk 2 - Source: XYZ.pdf]   │
   │ [Recent maintenance record #123]     │
   │ [Work order #456 - completed]        │
   │                                      │
   │ USER: Bu pompa için yağ değişim      │
   │ prosedürü nedir?                     │
   └──────────────────────────────────────┘
    │
    ▼
5. LLM generates answer with citations
    │
    ▼
6. Stream response to frontend (SSE)
```

---

## 4. Cost Analysis

### 4.1 LLM Selection — Cost-Optimized Stack

| Component | Choice | Cost | Rationale |
|-----------|--------|------|-----------|
| **Embedding** | OpenAI text-embedding-3-small | $0.02/1M tokens | En ucuz production-grade embedding |
| **Generation (primary)** | GPT-4o-mini | $0.15 input / $0.60 output per 1M | Güvenilir, teknik Q&A'da iyi |
| **Generation (budget alt)** | DeepSeek R1 | $0.12 / $0.20 per 1M | Daha ucuz, off-peak %75 indirim |
| **Vector DB** | pgvector (PostgreSQL ext.) | $0/ek maliyet | Mevcut PostgreSQL'e extension |

### 4.2 Monthly Cost Projections

**Senaryo: 50 aktif kullanıcı, günde ortalama 20 soru/kullanıcı**

| Kalem | Hesaplama | Aylık Maliyet |
|-------|-----------|---------------|
| Embedding (dokuman indexleme) | 100 manual × 50 sayfa × 500 token = 2.5M token | ~$0.05 (tek seferlik) |
| Embedding (sorgu) | 1000 soru/gün × 100 token × 30 gün = 3M token | ~$0.06 |
| LLM input (context + soru) | 1000 × 2000 token × 30 = 60M token | ~$9.00 (GPT-4o-mini) |
| LLM output (cevap) | 1000 × 500 token × 30 = 15M token | ~$9.00 (GPT-4o-mini) |
| **TOPLAM** | | **~$18/ay** |

**Senaryo: 500 aktif kullanıcı (scale)**

| Kalem | Aylık Maliyet |
|-------|---------------|
| Tüm LLM maliyetleri | ~$180/ay |
| pgvector (mevcut DB) | $0 ek |
| **TOPLAM** | **~$180/ay** |

> Not: Bu maliyetler çok düşük. Gerçek maliyet driver'ı LLM değil, sunucu CPU/RAM olacak.

### 4.3 Caching Strategy (Maliyet Düşürme)

- **Semantic cache:** Benzer sorulara aynı cevabı ver (embedding similarity > 0.95)
- **Popular Q&A cache:** En çok sorulan 50 soru → cache'le, LLM çağırma
- **Chunk cache:** Sık erişilen manual chunk'larını memory'de tut
- **Tahmini tasarruf:** %40-60 LLM call reduction

---

## 5. Database Schema (New Models)

```prisma
// pgvector extension required
// In migration: CREATE EXTENSION IF NOT EXISTS vector;

model DocumentChunk {
  id          String   @id @default(cuid())
  companyId   String
  documentId  String
  content     String   // raw text content
  embedding   Unsupported("vector(1536)")
  metadata    Json     // { page, section, source_file, chunk_index }
  chunkIndex  Int
  createdAt   DateTime @default(now())

  company     Company  @relation(fields: [companyId], references: [id])
  document    Document @relation(fields: [documentId], references: [id])

  @@index([companyId])
  @@index([documentId])
}

model AiConversation {
  id          String   @id @default(cuid())
  companyId   String
  userId      String
  title       String   @default("New Conversation")
  contextType String?  // "facility" | "system" | "part" | "work_order"
  contextId   String?  // related entity ID
  createdAt   DateTime @default(now())
  updatedAt   DateTime @updatedAt

  company     Company      @relation(fields: [companyId], references: [id])
  user        User         @relation(fields: [userId], references: [id])
  messages    AiMessage[]

  @@index([companyId])
  @@index([userId])
}

model AiMessage {
  id             String   @id @default(cuid())
  conversationId String
  role           String   // "user" | "assistant"
  content        String
  sources        Json?    // [{ documentId, chunkId, page, snippet }]
  tokensUsed     Int      @default(0)
  createdAt      DateTime @default(now())

  conversation   AiConversation @relation(fields: [conversationId], references: [id])

  @@index([conversationId])
}

model AiUsageLog {
  id          String   @id @default(cuid())
  companyId   String
  userId      String
  requestType String   // "chat" | "summarize" | "generate_wo" | "analyze"
  model       String   // "gpt-4o-mini" | "deepseek-r1"
  inputTokens Int
  outputTokens Int
  cost        Float    // calculated cost in USD
  createdAt   DateTime @default(now())

  company     Company  @relation(fields: [companyId], references: [id])

  @@index([companyId])
  @@index([createdAt])
}
```

---

## 6. API Endpoints

### Phase A (MVP)

```
POST   /v1/ai/documents/:documentId/index   — Trigger document chunking + embedding
GET    /v1/ai/documents/:documentId/status   — Check indexing progress
POST   /v1/ai/ask                            — Ask a question (RAG)
GET    /v1/ai/conversations                  — List conversations
GET    /v1/ai/conversations/:id              — Get conversation with messages
DELETE /v1/ai/conversations/:id              — Delete conversation
GET    /v1/ai/usage                          — Current month token usage
```

### Phase B (Work Context)

```
POST   /v1/ai/analyze/maintenance/:id        — Analyze a maintenance record
POST   /v1/ai/suggest/work-order             — Generate work order draft
GET    /v1/ai/faq/:contextType/:contextId    — Pre-populated FAQs
POST   /v1/ai/summarize/document/:id         — Summarize a document
```

### Phase C (Advanced)

```
POST   /v1/ai/ask-with-image                 — Multimodal question with photo
GET    /v1/ai/predict/maintenance/:partId    — Predictive maintenance suggestion
POST   /v1/ai/generate/checklist             — Generate maintenance checklist
```

---

## 7. Frontend Components

### 7.1 CoPilot Page (`/copilot`)

Full-page chat interface:
- Sol: Conversation listesi (sidebar)
- Orta: Chat mesajları + streaming response
- Sağ: Context panel (seçili facility/system/part bilgisi)
- Alt: Input bar + voice button + file attach

### 7.2 Inline CoPilot (Side Panel)

Maintenance, WorkOrder, FacilityDetail sayfalarında:
- Sağ kenardan açılan slide-over panel
- Otomatik context: o sayfadaki facility/part/work order
- "Bu ekipman hakkında sor" butonu
- Küçültülebilir, sayfalar arası persistent

### 7.3 Key Components

```
components/
  ai/
    AiChatPanel.tsx        — Ana chat UI (reusable)
    AiMessageBubble.tsx    — Mesaj balonu (user/assistant)
    AiSourceCitation.tsx   — Kaynak referansı badge
    AiStreamingText.tsx    — Streaming response animation
    AiContextSelector.tsx  — Facility/System/Part seçici
    AiVoiceInput.tsx       — Ses ile soru (Phase C)
    AiPhotoInput.tsx       — Fotoğraf ekleme (Phase C)
    AiUsageMeter.tsx       — Token kullanım göstergesi
    AiSuggestionChip.tsx   — Önerilen soru chip'leri
    AiInlinePanel.tsx      — Side panel wrapper
```

### 7.4 Zustand Store

```typescript
// store/aiStore.ts
interface AiStore {
  // Chat state
  conversations: Conversation[]
  activeConversationId: string | null
  messages: Message[]
  isStreaming: boolean

  // Context
  context: {
    facilityId?: string
    systemId?: string
    partId?: string
    workOrderId?: string
  }

  // Usage
  monthlyTokensUsed: number
  monthlyTokenLimit: number

  // Actions
  sendMessage: (content: string) => Promise<void>
  setContext: (ctx: Partial<Context>) => void
  loadConversations: () => Promise<void>
  createConversation: () => Promise<string>
}
```

---

## 8. Backend Service Design

### 8.1 Core Service

```typescript
// services/aiCopilotService.ts

class AiCopilotService {
  // Document Processing
  async indexDocument(documentId: string, tenantId: string): Promise<void>
  async deleteDocumentChunks(documentId: string): Promise<void>

  // RAG Query
  async ask(params: {
    question: string
    conversationId: string
    tenantId: string
    userId: string
    context?: { facilityId?, systemId?, partId? }
  }): AsyncGenerator<string> // streaming

  // Context Assembly
  private async retrieveRelevantChunks(
    query: string, tenantId: string, limit: number
  ): Promise<DocumentChunk[]>

  private async assembleContext(
    chunks: DocumentChunk[],
    context?: EntityContext
  ): Promise<string>

  // Cost Tracking
  private async logUsage(params: UsageLogParams): Promise<void>
}
```

### 8.2 Embedding Service

```typescript
// services/embeddingService.ts

class EmbeddingService {
  async embedText(text: string): Promise<number[]>
  async embedBatch(texts: string[]): Promise<number[][]>
  async chunkDocument(text: string, options?: ChunkOptions): string[]
}
```

### 8.3 LLM Provider Abstraction

```typescript
// services/llmProvider.ts

interface LLMProvider {
  chat(messages: Message[], options?: LLMOptions): AsyncGenerator<string>
  countTokens(text: string): number
}

// Implementations:
class OpenAIProvider implements LLMProvider { ... }
class DeepSeekProvider implements LLMProvider { ... }

// Factory:
function createLLMProvider(config: LLMConfig): LLMProvider
```

---

## 9. Security & Multi-Tenancy

### 9.1 Tenant Isolation (Critical)

- Tüm DocumentChunk sorguları `companyId` filtrelemeli
- pgvector similarity search'te `WHERE companyId = :tenantId` zorunlu
- AiConversation ve AiMessage tenant-scoped
- Bir tenant'ın manual'i başka tenant'ın RAG sonuçlarında ASLA görünmemeli

### 9.2 Rate Limiting

```typescript
// Plan-based limits
const AI_LIMITS = {
  free:       { questionsPerDay: 10,  tokensPerMonth: 50_000 },
  starter:    { questionsPerDay: 50,  tokensPerMonth: 500_000 },
  pro:        { questionsPerDay: 200, tokensPerMonth: 2_000_000 },
  enterprise: { questionsPerDay: -1,  tokensPerMonth: -1 } // unlimited
}
```

### 9.3 Data Privacy

- LLM API'ye gönderilen veride sadece ilgili tenant'ın datası
- Kişisel bilgiler (crew isimleri vb.) prompt'ta maskelenebilir
- Conversation geçmişi tenant tarafından silinebilir
- GDPR uyumu: data export ve deletion desteği

---

## 10. New Dependencies

### Backend

```json
{
  "openai": "^4.x",           // LLM + Embedding API
  "pdf-parse": "^1.x",        // PDF text extraction
  "mammoth": "^1.x",          // DOCX text extraction
  "pgvector": "^0.x",         // pgvector node client
  "tiktoken": "^1.x"          // Token counting
}
```

### Frontend

```json
{
  // No new dependencies needed
  // Web Speech API is native browser API
  // SSE via native EventSource
  // All UI built with existing Tailwind + Framer Motion
}
```

### PostgreSQL Extension

```sql
CREATE EXTENSION IF NOT EXISTS vector;
```

---

## 11. Migration Plan

### Database Migration Steps

1. Enable pgvector extension
2. Create DocumentChunk table with vector column
3. Create AiConversation + AiMessage tables
4. Create AiUsageLog table
5. Add `aiCopilotEnabled` field to Company model (feature flag)
6. Create vector similarity search index:
   ```sql
   CREATE INDEX ON document_chunks
   USING ivfflat (embedding vector_cosine_ops)
   WITH (lists = 100);
   ```

### Rollout Strategy

1. **Internal testing:** Kendi test tenant'ında
2. **Beta:** 2-3 seçili müşteriye açma
3. **GA:** Tüm plan'lardaki müşterilere (limit'li)

---

## 12. Success Metrics

| Metric | Target | How to Measure |
|--------|--------|----------------|
| Ortalama yanıt süresi | < 5 saniye | AiUsageLog timestamps |
| Doğru cevap oranı | > 80% | Kullanıcı feedback (thumbs up/down) |
| Günlük aktif kullanım | > 30% of users | AiUsageLog unique users |
| Manuel arama süresi azalması | > 50% | Kullanıcı anketi |
| Aylık LLM maliyeti (50 user) | < $20 | AiUsageLog cost sum |

---

## 13. Risks & Mitigations

| Risk | Olasılık | Etki | Mitigation |
|------|----------|------|------------|
| Yanlış bilgi verme (hallucination) | Orta | Yüksek | Source citation zorunlu, "emin değilim" disclaimer, confidence score |
| Manual parsing kalitesi düşük | Orta | Orta | OCR fallback, chunk quality validation |
| Maliyet kontrolden çıkma | Düşük | Orta | Hard token limit per tenant, cache agresif kullanım |
| pgvector performans (büyük veri) | Düşük | Orta | IVFFlat index, partition by tenant |
| Tenant data leakage | Çok düşük | Kritik | Tüm sorgularda companyId filter, integration test |

---

## 14. Open Questions

1. **Pre-loaded manuals:** Genel denizcilik manuallerini (IMO, SOLAS, ISM Code) biz önceden yükleyip tüm tenant'lara sunmalı mıyız? Bu büyük bir value-add olur ama lisanslama konusu var.

2. **Dil desteği:** Chat Türkçe mi İngilizce mi olacak? Manüaller genelde İngilizce ama kullanıcılar Türkçe soru sorabilir. Cross-language RAG gerekebilir.

3. **Offline mode:** Gemi seyir halindeyken internet olmayabilir. Basit bir offline Q&A cache'i gerekli mi?

4. **Pricing:** AI CoPilot ayrı bir add-on mu olacak, yoksa mevcut planlara mı dahil?
