# Architecture and boundaries

Reviewed: 2026-10-23. This document separates the operating contract from source observations. Inspect the exact checkout's implementation before changing behavior.

## Product and scope

Neryth is a multi-tenant CMMS. A company owns facilities; each facility owns its sector and feature gates. Maritime is the approved entry market. The architectural sector set remains Default, Maritime, Aviation, Manufacturing, Facility Management, Transportation, Energy, Telecommunications, Agriculture, Construction, and Water & Wastewater.

Measurements are entered by users in the established product scope. A telemetry plan, marketing document, or dependency is not proof of a sensor integration. AI/manual assistance, predictive claims, and offline behavior require their own source and runtime evidence.

## Application responsibilities

| Area | Main ownership and contract |
|---|---|
| `backend/src/routes/` | HTTP handlers, authentication/facility/role checks, validation |
| `backend/src/services/` | Domain operations, reporting, messaging, AI services |
| `backend/src/middleware/` | Tenant, authentication, facility, authorization, input/error policy |
| `backend/src/config/tenantPrisma.ts` | Tenant-scoped data boundary |
| `backend/prisma/` | Schema and ordered migrations; never rewrite baseline or lock |
| `backend/src/workers/`, `queues/`, `socket/` | Background jobs and realtime |
| `frontend/src/pages/`, `components/` | Routed user experience and reusable UI |
| `frontend/src/services/`, `hooks/` | API clients and TanStack Query integration |
| `frontend/src/store/` | Zustand application state |
| `frontend/src/i18n/` | Locales, formatting, and translation contract |
| `frontend/src/db/` | Existing local/PWA storage; capability must be checked per checkout |
| `shared/` | Shared domain types and package boundary; verify manifest export/build behavior before use |
| `mobile/` | Main prototype; separate native candidate has its own architecture and checks |
| `landing_page/` | Public product surface, bilingual content, generated assets |
| `god-dashboard/` | Isolated admin application; separate ownership and instructions |

Main frontend manifest inspection confirmed React 18, Vite 7, router 6, Vitest 3, TanStack Query 5, Zustand 4.5, and Dexie 4.4. Main backend schema/bootstrap/config/CI contents are cloud-backed and were not revalidated. The later candidate's different versions are recorded in [project state](PROJECT_STATE.md).

See [the source module map](MODULE_MAP.md) for per-area file metadata and exact path discovery.

## Security invariants

1. **Company isolation:** tenant data goes through the tenant-scoped Prisma client. Raw/global client access is not a substitute for tenant context.
2. **Assigned-facility isolation:** non-admin access and RAG/vector retrieval must enforce both `companyId` and the authorized `facilityId`.
3. **Deny-by-default roles:** `SUPER_ADMIN > ADMIN > MANAGER > TECHNICIAN > VIEWER > REQUESTER`. REQUESTER cannot see costs/technician assignments; VIEWER cannot write; TECHNICIAN cannot edit PM schedules or approve work orders; MANAGER cannot change company settings/billing; ADMIN cannot cross tenants. Only SUPER_ADMIN manages sectors/feature flags. Facility creation is ADMIN-only. Self-elevation is forbidden.
4. **Facility feature gating:** backend `checkFacilityFeature()` and frontend `useFacilityFeatures()` / `RequireFeature` preserve the facility's sector boundary.
5. **Error contract:** API failures use `{ "error": { "code": "ERROR_CODE", "message": "Human readable message" } }`.
6. **Locale parity:** user-facing strings use i18n; additions exist in all required locales with placeholders preserved.
7. **External effects:** queues, uploads, email, provider calls, and offline sync inherit authorization and failure boundaries. A local fixture must not become an unscoped production write.

These are requirements, not a claim that an authenticated security test was run during documentation maintenance.

## Data and migrations

The main migration directory has 45 migration directories, beginning with `20260710120000_v76_baseline` and ending with `20260805170000_user_session_security_version`. Preserve their order and `migration_lock.toml`. The schema's model count is not stated because the main schema was unavailable locally.

The separate native candidate has 75 migration directories and 110 models. Applying it to production requires independent migration and operational approval; documentation counts do not indicate applied production migrations.

## AI and native evidence

Historical configuration uses OpenAI-backed chat/manual/RAG with 1,536-dimensional embeddings; the inspected candidate uses `gpt-4o-mini` and `text-embedding-3-small`. Main current defaults were not re-read. Provider selection or an API key's presence is not successful provider execution.

The native candidate includes stronger offline/session/evidence mechanisms than main's prototype. Requests, QR authorization, supervisor approval, revocation, and privacy mutations remain online-only in that candidate's documented contract. Never market candidate source inspection as physical-device, real-account, or store proof.
