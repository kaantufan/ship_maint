# /v6-phase6 — AI & RAG Infrastructure

## Objective
Set up pgvector extension, Ollama integration, and document processing pipeline to enable RAG (Retrieval-Augmented Generation) for AI chatbots.

## Tasks

### 6.1 PostgreSQL pgvector Extension
- Enable pgvector in PostgreSQL: `CREATE EXTENSION IF NOT EXISTS vector;`
- Verify vector type available: `SELECT typname FROM pg_type WHERE typname = 'vector';`
- Document in migration script

### 6.2 Database Schema for Embeddings
- Create `document_embeddings` table:
  ```
  id SERIAL PRIMARY KEY
  document_id UUID NOT NULL (FK → documents)
  company_id UUID NOT NULL (FK → companies, tenant isolation)
  facility_id UUID (FK → facilities, optional per document type)
  chunk_index INT NOT NULL (sequential chunk order)
  content TEXT NOT NULL (512-1024 token chunk)
  embedding vector(1024) (Qwen3-Embedding-8B output dimension)
  metadata JSONB (tenant_id, facility_id, document_type, page_number, source_url)
  created_at TIMESTAMP DEFAULT NOW()
  CONSTRAINT tenant_facility_isolation UNIQUE(company_id, facility_id, document_id, chunk_index)
  CREATE INDEX idx_document_embeddings_company_id ON document_embeddings(company_id)
  CREATE INDEX idx_document_embeddings_facility_id ON document_embeddings(facility_id)
  CREATE INDEX idx_document_embeddings_vector ON document_embeddings USING ivfflat(embedding vector_cosine_ops)
  ```
- Create `rag_conversations` table:
  ```
  id SERIAL PRIMARY KEY
  user_id UUID NOT NULL (FK → users)
  company_id UUID NOT NULL (FK → companies, tenant isolation)
  facility_id UUID (FK → facilities, optional)
  chatbot_type ENUM('help', 'manual', 'maintenance') NOT NULL
  messages JSONB [{role: 'user'|'assistant', content: string, timestamp, source_citations: string[]}]
  metadata JSONB (document_id, equipment_id, work_order_id)
  created_at TIMESTAMP DEFAULT NOW()
  CREATE INDEX idx_rag_conversations_company_id ON rag_conversations(company_id)
  CREATE INDEX idx_rag_conversations_user_id ON rag_conversations(user_id)
  ```
- Run migration: `npx prisma migrate dev --name add-pgvector-rag-tables`

### 6.3 Ollama Integration Service
- Create `backend/src/services/ai/ollamaService.ts`:
  - Initialize Ollama client (base URL: `http://ollama:11434`)
  - `generateEmbedding(text: string): Promise<number[]>` — uses Qwen3-Embedding-8B model
  - `chatCompletion(messages, systemPrompt): Promise<{content: string, tokens: number}>` — uses Llama 3.3 8B
  - Error handling: fallback to mock embeddings if Ollama unavailable
  - Rate limiting: queue requests, max 5 concurrent
- Ensure Ollama models pulled: `ollama pull qwen3-embedding-8b && ollama pull llama3.3:8b`

### 6.4 Document Processing Pipeline
- Create `backend/src/services/ai/documentProcessor.ts`:
  - PDF extraction: use `pdf-parse` library
  - Markdown conversion: extract text, preserve structure
  - Semantic chunking:
    - Target chunk size: 512-1024 tokens (use tokenizer from `js-tiktoken`)
    - Overlap: 10-20% (overlap_tokens = Math.ceil(chunk_size * 0.15))
    - Preserve sentence boundaries
  - Embedding generation: call ollamaService per chunk
  - pgvector storage: batch insert with tenant_id + facility_id filtering
  - Error tracking: log failed chunks, skip and continue
  - Metadata enrichment: extract document type, source, date

### 6.5 RAG Query Service
- Create `backend/src/services/ai/ragService.ts`:
  - `queryVectors(userQuery, companyId, facilityId?, topK=5): Promise<{chunks, confidence, sources}>`
    - Embed user query using ollamaService
    - Vector similarity search: `cosine_similarity(embedding, query_embedding) > 0.7`
    - **CRITICAL**: Filter by `company_id = ? AND (facility_id = ? OR facility_id IS NULL)`
    - Return top-K results ranked by similarity score
    - Attach source citations (document title, page number, chunk index)
  - `assembleContext(chunks): string` — format chunks for LLM context window (max 4000 tokens)
  - `queryLLM(userQuery, context, chatbotType): Promise<{answer, confidence, sources}>` — call ollamaService.chatCompletion with system prompt tailored to chatbot type
  - Confidence scoring: `(vector_score + llm_logprobs) / 2`
  - Threshold enforcement: if confidence < 0.7, prepend "Yeterli güven ile cevap veremiyorum"

### 6.6 API Routes
- Create `backend/src/routes/ai.ts`:
  - `POST /api/ai/chat` — chatbot message (req: {message, chatbotType, facilityId}, res: {answer, sources, confidence})
  - `POST /api/ai/embed-document` — upload & embed manual/document (req: {documentFile, documentType, facilityId}, res: {jobId})
  - `GET /api/ai/conversations/:conversationId` — fetch conversation history (res: {messages[]})
  - `GET /api/ai/conversations` — list user conversations (res: {conversations[]})
  - `DELETE /api/ai/conversations/:conversationId` — clear conversation
  - All routes require: authenticate, tenantResolver, requireRole(VIEWER+), rateLimit(10/min)
  - Validate: chatbot_type in enum, confidence >= 0 && <= 1, facility_id belongs to company

### 6.7 BullMQ Async Job
- Create `backend/src/jobs/embedDocumentJob.ts`:
  - Triggered on file upload via API
  - Job queue: `embedding-queue` (max 3 concurrent workers)
  - Process:
    1. Fetch document from storage
    2. Extract text using documentProcessor
    3. Chunk & embed using ollamaService
    4. Batch insert into document_embeddings with tenant_id
    5. Update document.embeddedAt timestamp
    6. Emit `DOCUMENT_EMBEDDED` event
  - Retry: 3 attempts on failure, exponential backoff
  - Timeout: 10 minutes per document
  - Error notification: log to audit trail

### 6.8 Rate Limiting
- Add AI-specific rate limiter: 10 requests/minute per user
- Apply to: `/api/ai/chat`, `/api/ai/embed-document`
- Return 429 if exceeded, with `Retry-After` header

## Acceptance Criteria
- [ ] pgvector extension enabled in PostgreSQL
- [ ] document_embeddings & rag_conversations tables created with correct indexes
- [ ] Ollama service responds to embedding requests (test: embed "hello world" → 1024-dim vector)
- [ ] Document processor chunks test PDF into 5+ chunks, embeds all
- [ ] RAG query returns top-3 similar chunks with confidence scores > 0.7
- [ ] API routes: POST /api/ai/chat returns {answer, sources, confidence}
- [ ] Cross-tenant isolation: Company B cannot see Company A's embeddings or conversations
- [ ] Rate limit: 11th request within 60 seconds → 429 Locked
- [ ] BullMQ job: document embedding queued, completed, audit logged
- [ ] Backend build: 0 errors
- [ ] Maritime regression: unchanged behavior

## Estimated Time
4-5 hours (Ollama setup + pipeline integration)
