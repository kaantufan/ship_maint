# /v6-phase7 — AI Chatbots (Help, Manual, Maintenance)

## Objective
Build three specialized chatbot UIs (Help Assistant, Manual Chatbot, Maintenance Assistant) with RAG backends and conversation history persistence.

## Tasks

### 7.1 Chat UI Component
- Create `frontend/src/components/chat/ChatPanel.tsx`:
  - Expandable floating panel (bottom-right corner, 380px wide)
  - Message bubbles: user (right-aligned, blue), assistant (left-aligned, gray)
  - Typing animation: three-dot animation during LLM response
  - Source citations: expandable card showing "Kaynak: [Document] - Sayfa 5"
  - Confidence indicator: colored badge (green >0.8, yellow 0.6-0.8, red <0.6)
  - Minimize/maximize/close buttons
  - Auto-scroll to latest message
  - Persist chat history per session

### 7.2 Help Assistant (Kullanım Yardımcısı)
- Accessible via **? icon on every page** (top-right corner)
- Pre-seeded RAG with help documents:
  - Seed content: explain each feature (Work Orders, PM, Fleet, Checklist, SLA, Reporting, AI Chatbots, etc.)
  - Create documents: `backend/src/seeds/helpDocuments.ts`
  - Each document: title, description, content (markdown format)
  - Load via seed job on first company signup
  - Trigger embedding on seed completion
- Context-aware:
  - Inject current page URL into system prompt: "Pengguna saat ini berada di halaman: /work-orders"
  - Help assistant references relevant feature docs
  - Example: on `/checklist` page, prioritize checklist-related help
- Source attribution: "Bu bilgiyi Yardım Sayfası → [section] bölümünde bulabilirsiniz"
- No conversation history for Help Assistant (stateless per session)

### 7.3 Manual Chatbot
- Accessible on **manual/document detail pages**
- Auto-trigger RAG embedding:
  - When manual uploaded or document attached to work order
  - BullMQ job calls `documentProcessor.process()`
  - Show progress: "Doküman işleniyor... %25 tamamlandı"
  - After completion: "Doküman hazır, şimdi sormaya başlayabilirsiniz"
- Per-manual conversation context:
  - Store `facilityId` + `documentId` in rag_conversations.metadata
  - Query vectors filters by documentId
  - User can ask: "Bu manualın sayfa 3'te ne yazıyor?" → system returns page 3 chunks
- Page/section references:
  - Metadata includes chunk_index, page_number
  - Citation format: "Bu bilgiyi manualın sayfa X, bölüm Y'de bulabilirsiniz"
- Confidence threshold: if <0.6, respond "Bu konuda manualda kesin bilgi bulamadım"

### 7.4 Maintenance Assistant (Bakım Asistanı)
- General maintenance knowledge chatbot (no document-specific RAG)
- Pre-seeded with CMMS best practices:
  - Preventive maintenance strategies
  - Equipment failure modes & mitigation
  - Spare parts inventory optimization
  - Technician scheduling best practices
  - Safety checklists & compliance
  - Create seed: `backend/src/seeds/maintenanceDocuments.ts`
- Confidence threshold enforcement:
  - If confidence < 0.7: "Bu konuda kesin bilgi veremiyorum. Lütfen bir uzmanla görüşün."
  - Never guess or hallucinate detailed technical info
  - If uncertain: say "Bu bilgiyi araştırmam gerekiyor" + suggest expert contact
- Per-facility conversation history (shared maintenance knowledge, not proprietary)
- Example Q&A:
  - Q: "Dıştı pompaları için optimal PM aralığı nedir?"
  - A: [returns CMMS best practices] + "Bu bilgiyi en iyi şekilde uygulamak için teknik ekibinize danışın"

### 7.5 Chatbot Selector
- Add **chatbot type dropdown** on pages supporting multiple chatbots:
  - `/work-orders`: Help + Maintenance
  - `/manual` detail: Help + Manual + Maintenance (3-tab interface)
  - All pages: Help + Maintenance (default)
- Tab-based switch: clicking tab loads new conversation history
- Persist last-used chatbot type in localStorage per user

### 7.6 Conversation History Persistence
- Store in `rag_conversations` table per user, per facility, per chatbot type
- Schema: {user_id, company_id, facility_id, chatbot_type, messages[], metadata}
- Frontend API calls:
  - `useAIChatHistory()` hook: fetch & cache via TanStack Query
  - `useAIChat()` mutation: POST /api/ai/chat, append to local state
  - Auto-save: every 5 messages to backend
- Deletion: user can clear conversation via "Geçmişi Temizle" button (soft delete, audit logged)
- Expiration: auto-delete conversations older than 90 days (BullMQ cron job)

### 7.7 Localization Strings
- Add i18n keys:
  - `chat.help_assistant`, `chat.manual_assistant`, `chat.maintenance_assistant`
  - `chat.typing`, `chat.loading`, `chat.error`, `chat.confidence_low`
  - `chat.source_attribution`, `chat.chat_history_cleared`
  - All labels in 11 languages (critical: Turkish translations)

## Acceptance Criteria
- [ ] Chat panel appears on all pages with proper styling
- [ ] Help Assistant: loads help documents, answers feature questions, cites sources
- [ ] Manual Chatbot: embeds PDF, answers manual-specific queries, shows page numbers
- [ ] Maintenance Assistant: answers general maintenance questions, respects confidence threshold
- [ ] Chatbot selector: switches between types, persists history per type
- [ ] Conversation history: fetched & saved to database, persists after page refresh
- [ ] Confidence badges: visual indicators match score ranges (green/yellow/red)
- [ ] Source citations: display document title, page/section, include clickable link
- [ ] Turkish translations: reviewed by native speaker, all keys translated
- [ ] Cross-tenant isolation: Company B cannot access Company A's manual conversations
- [ ] Mobile responsive: chat panel works on 320px viewports
- [ ] Performance: chat response <3s, history load <1s
- [ ] Frontend build: 0 errors

## Estimated Time
5-6 hours (UI + React hooks + i18n + testing)
