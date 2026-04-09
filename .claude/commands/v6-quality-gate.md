# /v6-quality-gate — Phase Quality Gate (14 Checks)

Run the 14-point quality check protocol after each phase (6-9). Phase 10 uses `/final-gate` instead.

## Protocol

### 1. TypeScript Build
```bash
cd backend && npx tsc --noEmit
cd frontend && npx tsc --noEmit
```
**Result:** 0 errors required

### 2. Frontend Build
```bash
cd frontend && npm run build
```
**Result:** 0 errors, successful dist/ creation

### 3. Backend Build
```bash
cd backend && npm run build
```
**Result:** 0 errors, successful dist/ creation

### 4. Unit Tests
```bash
cd backend && npx vitest run
```
**Result:** All tests pass, coverage > 80%

### 5. Lint (ESLint)
```bash
npx eslint . --max-warnings 0
```
**Result:** 0 errors, 0 warnings

### 6. Security Audit
```bash
npm audit --audit-level=high
```
**Result:** 0 high/critical vulnerabilities

### 7. Tenant Isolation Test
- Verify: Company B user CANNOT access Company A's data
- Test endpoints:
  - GET /api/work-orders (should only return user's company WOs)
  - GET /api/facilities (should only return user's assigned facilities)
  - GET /api/equipment (should only return user's company equipment)
- Verify cross-tenant vector queries blocked: POST /api/ai/chat with Company A credentials cannot retrieve Company B's embeddings
- **Result:** ALL queries filtered by tenantId, ZERO leaks

### 8. RBAC Test
- Verify unauthorized access blocked:
  - REQUESTER cannot POST /api/work-orders (403)
  - TECHNICIAN cannot PATCH /api/pm-schedules (403)
  - VIEWER cannot POST to any endpoint (403)
- **Result:** All unauthorized attempts return 403

### 9. Feature Flag Test (V6 Phases 6-9)
- Verify feature gating working:
  - Set `features.ai` = false → AI chatbot UI hidden
  - Set `features.predictive` = false → prediction widgets hidden
  - Set `features.reporting` = false → Reports page hidden
  - Set `features.apiGateway` = false → /api/external routes blocked
- **Result:** Feature flags toggle UI/API correctly

### 10. AI/RAG Test (Phase 6+)
- Verify RAG pipeline:
  - POST /api/ai/embed-document: upload PDF, verify embeddings created in pgvector
  - POST /api/ai/chat: query chatbot, verify response + sources + confidence (0-1)
  - Verify confidence threshold: if <0.7, response includes "Yeterli güven ile..."
  - Verify tenant filtering: Company A cannot query Company B's documents
- **Result:** embeddings stored, queries return relevant results with citations

### 11. Chatbot Test (Phase 7)
- Help Assistant: ask feature question ("PM nasıl oluşturum?"), verify answer + source attribution
- Manual Chatbot: embed PDF, ask question about content, verify page number cited
- Maintenance Chatbot: ask general maintenance question, verify CMMS best practice answer
- **Result:** all three chatbots functional + confident responses

### 12. Predictive AI Test (Phase 8)
- Failure prediction: 25+ WOs on equipment → returns failure risk 0-100 + confidence
- Cost forecast: 14+ months data → returns quarterly forecast $ + bounds
- Parts demand: 8+ months consumption → returns recommended order qty
- Technician matching: assign WO → shows top-3 matching technicians + scores
- **Result:** all predictions return numeric results + confidence or "Yeterli veri yok"

### 13. Reporting Test (Phase 9)
- Generate WO Summary report: PDF + CSV + Excel
- Schedule report: create daily scheduled report, verify BullMQ job queued
- External API: create WO via `/api/external/work-orders` using API key
- **Result:** reports export successfully, scheduled jobs execute, API auth works

### 14. Maritime Regression
- Complete maritime flow: register maritime company → create vessel → create WO → PM → report
- Verify terminology: "Gemi" (Vessel), "Kargo" (Cargo), "Motor" (Engine) correct
- Verify maritime-specific modules: Certificates, Surveys, Compliance enabled
- **Result:** maritime company fully functional, 0 regressions

## Verdict

| Result | Status | Action |
|--------|--------|--------|
| ALL 14 PASS | **GATE PASSED** | Proceed to next phase |
| 1-2 WARNINGS only | **PASS_WITH_WARNINGS** | Proceed, track issues |
| ANY BLOCKED | **GATE FAILED** | List issues, send back to implementer |

## Output Format

```
## Quality Gate — Phase [X]
**Date:** [YYYY-MM-DD]
**Verdict:** [PASSED / FAILED / PASS_WITH_WARNINGS]

| # | Check | Result | Details |
|---|-------|--------|---------|
| 1 | TS Build | PASS | 0 errors |
| 2 | FE Build | PASS | dist/ created |
| 3 | BE Build | PASS | dist/ created |
| 4 | Unit Tests | PASS | 245 pass, 85% coverage |
| 5 | Lint | PASS | 0 errors |
| 6 | Security Audit | PASS | 0 high/critical |
| 7 | Tenant Isolation | PASS | 10 tenants, 0 leaks |
| 8 | RBAC | PASS | 403 on unauthorized |
| 9 | Feature Flags | PASS | UI toggles correctly |
| 10 | RAG/AI | PASS | embeddings + chat working |
| 11 | Chatbots | PASS | all 3 types functional |
| 12 | Predictive AI | PASS | all 5 models return results |
| 13 | Reporting | PASS | exports + API + scheduling work |
| 14 | Maritime Regression | PASS | full flow intact |

### Blocking Issues
[if any]

### Warnings
[if any]
```
