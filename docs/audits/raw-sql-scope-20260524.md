# Raw-SQL Tenant Scope Audit — 2026-05-24

**Auditor:** neryth-cybersec (A3)
**Phase:** V7.2 Phase 2 (R5)
**Date:** 2026-05-24
**Status:** CERTIFIED with one escalation required (see adminAnalytics below)

---

## Scope

All `$queryRawUnsafe` and `$executeRawUnsafe` callsites across 5 target files. Each callsite
was verified to either (a) include a literal `WHERE "companyId" = $N` (or `company_id = $N`)
binding the tenant's identifier as a positional parameter, or (b) qualify for the platform-admin
exemption (cross-tenant aggregation is by design, behind `authenticateAdmin`).

---

## File-by-File Findings

### 1. `backend/src/services/ai/ragPipeline.ts`

| Callsite | Line | SQL fragment | companyId bound? | Verdict |
|----------|------|--------------|-----------------|---------|
| `storeEmbeddings` — INSERT | ~115 | `${companyId}` via tagged `$executeRaw` | Yes ($companyId param) | CLEAN |
| `clearDocumentEmbeddings` — DELETE | ~171 | `AND "companyId" = ${companyId}` via tagged `$executeRaw` | Yes | CLEAN |
| `searchVectors` | ~414 | `WHERE "companyId" = $2` | Yes, $2 = companyId | CLEAN |
| `getDocumentEmbeddingStats` | ~563 | `WHERE "companyId" = $1` | Yes, $1 = companyId | CLEAN |

**Verdict: ALL CLEAN**

---

### 2. `backend/src/utils/vectorSearch.ts`

| Callsite | Line | SQL fragment | companyId bound? | Verdict |
|----------|------|--------------|-----------------|---------|
| `searchSimilarDocuments` | ~152 | `"companyId" = $1` | Yes, $1 = companyId | CLEAN |
| `hybridSearch` | ~235 | `"companyId" = $1` | Yes, $1 = companyId | CLEAN |
| `getNearestNeighbors` — reference lookup | ~266 (pre-fix) | `WHERE id = $1` only | **NO — CO-1 LEAK** | **PATCHED** |
| `getNearestNeighbors` — similarity search | ~311 | `"companyId" = $2` | Yes, $2 = companyId | CLEAN |

**CO-1 Fix applied:** `getNearestNeighbors()` initial lookup now includes
`AND "companyId" = $2` binding `callerCompanyId` as a required parameter.
Function signature changed: `limit` is now the 4th parameter, `callerCompanyId` is 3rd.
No external callsites existed at time of patch.

**Verdict: PATCHED (CO-1), CLEAN after patch**

---

### 3. `backend/src/services/ai/costForecast.ts`

| Callsite | Line | SQL fragment | companyId bound? | Verdict |
|----------|------|--------------|-----------------|---------|
| `forecastCosts` — work_orders aggregate | ~36 | `WHERE company_id = $1` | Yes, $1 = companyId | CLEAN |

Note: column name is `company_id` (snake_case) matching the `work_orders` table DDL.
This is consistent and correct.

**Verdict: CLEAN**

---

### 4. `backend/src/services/ai/partsDemand.ts`

| Callsite | Line | SQL fragment | companyId bound? | Verdict |
|----------|------|--------------|-----------------|---------|
| `predictPartsDemand` — stock_movements | ~35 | `WHERE company_id = $1 AND inventory_item_id = $2` | Yes, $1 = companyId | CLEAN |

**Verdict: CLEAN**

---

### 5. `backend/src/routes/adminAnalytics.ts`

This route serves the god-dashboard analytics surface. All endpoints via the standard
route handlers (GET /overview, /users, /works, /feedback, /activity-logs, /companies/:id/users)
are behind `authenticateAdmin` and operate on cross-tenant aggregates BY DESIGN — these are
platform-admin queries only accessible to SUPER_ADMIN sessions. No companyId filter is expected
or appropriate for these endpoints.

**HOWEVER — two endpoints are MISSING `authenticateAdmin`:**

#### ESCALATION REQUIRED — P0 Finding Beyond Phase 2 Scope

| Endpoint | Line | Issue |
|----------|------|-------|
| `GET /api/admin/analytics/ai-usage` | 410 | No auth middleware — raw queries on `ai_cost_logs` (ALL tenants) accessible unauthenticated |
| `GET /api/admin/analytics/system-health` | 500 | No auth middleware — exposes row counts (companies, users, work_orders, embeddings), memory metrics, DB latency, and failed login counts unauthenticated |

**Severity:** CRITICAL (unauthenticated platform analytics exposure)
**OWASP:** A01 Broken Access Control, LLM06 Sensitive Info Disclosure (AI cost/usage data)
**Action required:** neryth-fixer or neryth-pm must add `authenticateAdmin` to both routes.
This is NOT patched in Phase 2 as it is beyond the scope of the raw-SQL tenant scope audit
and requires a separate decision to avoid accidental scope bleed. Escalated to release driver.

The raw-SQL queries in these two endpoints query platform-level tables without a `companyId`
filter, but that is by design for an analytics dashboard that intentionally aggregates across all
tenants. The core issue is the missing auth guard, not the absence of a companyId filter.

**Verdict for in-scope queries: BY DESIGN (platform-admin cross-tenant aggregation)**
**Verdict for auth guard: ESCALATED — requires fix before ship**

---

## Summary

| File | Raw-SQL calls | Clean | Patched | Escalated |
|------|--------------|-------|---------|-----------|
| ragPipeline.ts | 4 | 4 | 0 | 0 |
| vectorSearch.ts | 4 | 3 | 1 (CO-1) | 0 |
| costForecast.ts | 1 | 1 | 0 | 0 |
| partsDemand.ts | 1 | 1 | 0 | 0 |
| adminAnalytics.ts | 8 (route-level) | 6 (auth ok) | 0 | 2 (missing auth) |

**Phase 2 R5 certification: CONDITIONAL — vectorSearch CO-1 patched, adminAnalytics auth
escalation must be resolved before Phase 2 gate passes.**
