# /fix-input-validation — Phase 1.3

**Agent:** neryth_cybersec
**Phase:** 1 (Security Hardening)
**Estimated Time:** 4h

## Objective
Add express-validator input validation to all routes currently missing it.

## Routes Needing Validation

Read each route file and add validation chains for all POST/PUT/PATCH endpoints:

### Priority 1 (Data mutation with user input)
- `backend/src/routes/facilities.ts` — POST/PUT: name (required, maxLength 200), imoNumber (optional, 7 digits)
- `backend/src/routes/systems.ts` — POST/PUT: name (required), facilityId (UUID)
- `backend/src/routes/parts.ts` — POST/PUT: name (required), systemId (UUID), maintenanceIntervalDays (positive int)
- `backend/src/routes/maintenance.ts` — POST: partId (UUID), performedDate (ISO date), workDescription (required, maxLength 5000)
- `backend/src/routes/workOrders.ts` — POST/PUT: title (required, maxLength 300), type (enum), priority (enum)
- `backend/src/routes/inventory.ts` — POST/PUT: name (required), quantity (non-negative int)

### Priority 2 (Admin/config endpoints)
- `backend/src/routes/branding.ts` — PUT: appTitle (maxLength 100), colors (hex format validation)
- `backend/src/routes/apiKeys.ts` — POST: name (required, maxLength 100)
- `backend/src/routes/webhooks.ts` — POST: url (valid URL), events (array of valid event names)
- `backend/src/routes/documents.ts` — POST: validate maintenanceRecordId as UUID if provided

### Priority 3 (Reference data)
- `backend/src/routes/suppliers.ts` — POST/PUT: name (required), email (valid email if provided)
- `backend/src/routes/ranks.ts` — POST/PUT: name (required), level (positive int)
- `backend/src/routes/manuals.ts` — POST: title (required)

## Implementation Pattern

Create reusable validation chains in `backend/src/middleware/validators.ts` (may already exist):

```typescript
import { body, param, query } from 'express-validator';

export const validateUUID = (field: string) => param(field).isUUID().withMessage(`${field} must be a valid UUID`);
export const validateRequiredString = (field: string, maxLength = 500) =>
  body(field).trim().notEmpty().withMessage(`${field} is required`).isLength({ max: maxLength });
export const validateOptionalEmail = body('email').optional().isEmail().normalizeEmail();
export const validateHexColor = (field: string) =>
  body(field).optional().matches(/^#[0-9A-Fa-f]{6}$/).withMessage(`${field} must be a valid hex color`);
export const validatePositiveInt = (field: string) =>
  body(field).optional().isInt({ min: 1 }).withMessage(`${field} must be a positive integer`);
```

Apply to routes:
```typescript
router.post('/', authenticate, [
  validateRequiredString('name', 200),
  validateUUID('facilityId'),
], handleValidationErrors, async (req, res, next) => { ... });
```

## Validation
```bash
cd backend && npx tsc --noEmit
cd backend && npx vitest run
```
All existing tests must still pass. New validation should return 400 with proper error format.
