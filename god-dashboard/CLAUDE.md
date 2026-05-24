# god-dashboard — Isolated Admin Tenant (V7.1)

> **STOP**. This module is OUT-OF-SCOPE for the standard Neryth Layer 0-2 subagents (`neryth-pm`, `neryth-analyst`, `neryth-fixer`, `neryth-cybersec`, `neryth-ux`, `neryth-ai`, `fixer-control`, `neryth-tester`). They are configured to refuse work in this tree and the pre-tool-use hook will block their Edit/Write attempts here.

## Why isolated?

`god-dashboard` is the **platform-level admin console** for Neryth. It views ALL tenants, ALL facilities, audit logs across the entire system, and operational metrics. It does NOT belong to any tenant — it sits above them.

If the standard subagents could modify code here, they could:
- accidentally widen tenant-visibility into a tenant-scoped feature
- introduce data flows from god-dashboard into user-facing modules (tenant boundary breach)
- ship the wrong RBAC contract (god-dashboard gates on PLATFORM_ADMIN, but user dashboards require role-hierarchy)

**The cleanest rule is: god-dashboard has its own owner.** Changes here are made by Kaan directly, or by a dedicated `god-admin-fixer` subagent in the future (not yet created — V7.1 keeps it manual).

## What CAN happen here

- Kaan edits files directly
- `neryth-analyst` may READ this tree for cross-references when producing specs (read-only)
- `fixer-control` and `neryth-tester` may READ this tree to verify that `/admin/god` is unreachable for non-PLATFORM_ADMIN users

## What CANNOT happen here

- No Edit/Write by any standard subagent
- No imports from `god-dashboard/` into `backend/src/` or `frontend/src/`
- No shared types between tenant code and god-dashboard (use `shared/types/admin/` if you need)
- No env vars from god-dashboard read by user-facing code

## Ship-blocker rules

1. **GET /admin/god/** must return 403/404 for any role that is not `PLATFORM_ADMIN`. `neryth-tester` verifies this on every release.
2. The god-dashboard route prefix is unique (`/admin/god/`); never overlap with tenant-scoped `/api/v1/...`.
3. RBAC middleware on god-dashboard uses `requireSuperAdmin()`, not the standard `requireRole()`.

## Role Clarification (AdminRole enum)

The `AdminRole` enum has three levels: `SUPER_ADMIN > PLATFORM_ADMIN > PLATFORM_SUPPORT`.

- **`PLATFORM_ADMIN`** — the canonical gate for the god-dashboard itself (`backend/src/routes/godDashboard.ts` line 24). Platform owners who operate the system use this role.
- **`SUPER_ADMIN`** — reserved for managing other admin users (creating/demoting PLATFORM_ADMIN accounts). It is a higher authority role, not the god-dashboard gate.
- **`PLATFORM_SUPPORT`** — read-only support access; cannot access god-dashboard.

If Kaan decides `SUPER_ADMIN` should ALSO access god-dashboard (super-role bypass), tighten the route to accept both `PLATFORM_ADMIN` and `SUPER_ADMIN` — but do NOT change without explicit decision, since the current code is intentional.

## If a finding crosses the boundary

If `neryth-cybersec` or `fixer-control` finds an issue inside god-dashboard while auditing the broader codebase, they MUST:
1. Document the finding in `docs/audits/god-dashboard-<topic>-<YYYYMMDD>.md`
2. Open a decision-pending memo for Kaan
3. NOT patch the file themselves — escalate

## Architecture

- Frontend: React 18 / Vite 5 / TS (same stack as user-facing, but separate build)
- Backend mounting: `backend/src/routes/admin/god/*.ts` (when this subapp is mounted there)
- Auth: PLATFORM_ADMIN role, dedicated JWT scope `god:read` or `god:write`
- Audit: every god-action is logged in a separate `god_audit_log` table (tenant-isolated by NOT having tenantId)

## Related Files

- `docs/audits/` — security audits that may touch god-dashboard (read-only references)
- `backend/src/middleware/requireSuperAdmin.ts` — the role gate
- Hook protection: `.claude/hooks/pre-tool-use.sh` blocks all standard subagents from writing here
