# Error i18n Follow-up — V7.3 Backlog

**Date:** 2026-05-24
**Context:** V7.2 Phase 2.5 converted the top ~20 highest-traffic error responses in `suppliers`, `parts`, `workOrders`, and `personnel` routes to the `{ error: { code, message } }` envelope. The following remain for V7.3.

## V7.2 Errors Converted (Done)

| Route | Code |
|-------|------|
| suppliers DELETE | SUPPLIER_NOT_FOUND, SUPPLIER_DELETE_FAILED |
| suppliers GET single | SUPPLIER_NOT_FOUND, SUPPLIER_FETCH_FAILED |
| suppliers PUT | SUPPLIER_NOT_FOUND |
| parts GET single | PART_NOT_FOUND, PART_FETCH_FAILED |
| parts POST | SYSTEM_NOT_FOUND |
| workOrders GET single | WORK_ORDER_NOT_FOUND, WORK_ORDER_FETCH_FAILED |
| workOrders PUT waiting | WORK_ORDER_NOT_FOUND, WORK_ORDER_WAITING_FORBIDDEN |
| personnel GET single | PERSONNEL_NOT_FOUND, PERSONNEL_RANK_FORBIDDEN, PERSONNEL_FETCH_FAILED |

## V7.3 Backlog (Remaining Errors to Convert)

### suppliers.ts
- Create validation errors: still `{ success: false, error: 'Validation failed' }` — use `VALIDATION_FAILED`
- Update validation errors: same

### parts.ts
- List fetch: `Failed to fetch parts` — use `PARTS_FETCH_FAILED`
- Create part generic 500: `Failed to create part` — use `PART_CREATE_FAILED`
- Update part generic 500: `Failed to update part` — use `PART_UPDATE_FAILED`
- Delete part 404: `Part not found` — use `PART_NOT_FOUND`
- Delete part 500: `Failed to delete part` — use `PART_DELETE_FAILED`

### workOrders.ts
- List fetch 500: `Failed to fetch work orders` — use `WORK_ORDERS_FETCH_FAILED`
- Create 400 validation: standardize
- Status change BusinessRuleError: already uses message from service — wrap in code `WORK_ORDER_INVALID_TRANSITION`
- Status change OptimisticLockError: use `OPTIMISTIC_LOCK_CONFLICT`
- Assignment 404: `Work order not found` — use `WORK_ORDER_NOT_FOUND`

### personnel.ts
- List fetch 500: `Failed to fetch personnel` — use `PERSONNEL_FETCH_FAILED`
- Create generic 500: `Failed to create personnel` — use `PERSONNEL_CREATE_FAILED`
- Update generic 500: `Failed to update personnel` — use `PERSONNEL_UPDATE_FAILED`
- Approve 400: `Can only approve personnel with PENDING status` — use `PERSONNEL_INVALID_STATUS`
- Role management 403s: `Cannot assign a rank at or above your management level` — use `RANK_HIERARCHY_VIOLATION`

### maintenance.ts
- Various 404/403/500 — all still raw strings

### inventory.ts
- Stock movement errors: `Insufficient stock` — use `INSUFFICIENT_STOCK`
- Update part number conflict: `Part number already exists` — use `PART_NUMBER_CONFLICT`

## Approach for V7.3

1. Create `backend/src/utils/errorCodes.ts` with all codes as an enum/const.
2. Create a `createError(code, message)` helper that returns `{ error: { code, message } }`.
3. Sweep all routes to replace raw `{ success: false, error: '...' }` with `createError(...)`.
4. Add all codes to `frontend/src/i18n/locales/*.json` (11 locales).
5. Update frontend global toast handler to map `error.code → t(\`errors.${code}\`)`.
