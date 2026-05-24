# Raw-SQL Tenant Scope Audit — 2026-05-24

**Auditor:** neryth-cybersec (A3)
**Phase:** V7.2 Phase 2 (R5)
**Date:** 2026-05-24
**Status:** CERTIFIED — all findings resolved (vectorSearch CO-1 patched; adminAnalytics P2 defense-in-depth gap closed)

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

**P2 defense-in-depth gap (CLOSED):**

7 of 9 routes in this file carried per-route `authenticateAdmin` middleware (belt-and-suspenders
pattern). The remaining two — `/ai-usage` and `/system-health` — relied solely on the
mount-level `authenticateAdmin` in `routes/index.ts:157`:

```ts
v1.use('/admin/analytics', authenticateAdmin, adminAnalyticsRoutes);
```

Express runs mount-level middleware before any handler in the mounted router, so both endpoints
were always authenticated. There was no current vulnerability.

The gap is purely one of consistency and resilience: if a future refactor removed the mount-level
guard, these two routes would be left unprotected while the other 7 would remain safe via their
per-route guard.

**Fix applied:** Per-route `authenticateAdmin` added to both `/ai-usage` and `/system-health`,
matching the belt-and-suspenders pattern used by the other 7 routes. Three layers of defense now
in place for all routes: mount-level guard + per-route guard + platform-admin pragma on each raw
SQL callsite.

**Severity:** P2 defense-in-depth inconsistency (not a current vulnerability)
**OWASP:** A01 Broken Access Control (hardening only)

**Verdict: CLEAN — mount-level auth + new per-route auth + platform-admin pragma = three layers of defense**

---

## Summary

| File | Raw-SQL calls | Clean | Patched | Escalated |
|------|--------------|-------|---------|-----------|
| ragPipeline.ts | 4 | 4 | 0 | 0 |
| vectorSearch.ts | 4 | 3 | 1 (CO-1) | 0 |
| costForecast.ts | 1 | 1 | 0 | 0 |
| partsDemand.ts | 1 | 1 | 0 | 0 |
| adminAnalytics.ts | 8 (route-level) | 9 (all clean) | 0 (P2 gap closed) | 0 |

**Phase 2 R5 certification: COMPLETE — vectorSearch CO-1 patched, adminAnalytics P2 defense-in-depth
gap closed. All findings resolved. Ready for fixer-control + neryth-tester.**
