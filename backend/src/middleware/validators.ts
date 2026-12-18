import { body, param, query } from 'express-validator';

import { parseQuantityDecimalString, parseStockDecimalString } from '../lib/decimalString';

// Common validation chains
export const validateUUID = (field: string, location: 'param' | 'body' | 'query' = 'param') => {
    const validator = location === 'param' ? param(field) : location === 'body' ? body(field) : query(field);
    return validator
        .isUUID()
        .withMessage(`${field} must be a valid UUID`);
};

export const validateRequiredString = (field: string, maxLength = 255) => {
    return body(field)
        .trim()
        .notEmpty()
        .withMessage(`${field} is required`)
        .isLength({ max: maxLength })
        .withMessage(`${field} must be at most ${maxLength} characters`);
};

export const validateOptionalString = (field: string, maxLength = 255) => {
    return body(field)
        .optional({ values: 'falsy' })
        .trim()
        .isLength({ max: maxLength })
        .withMessage(`${field} must be at most ${maxLength} characters`);
};

/**
 * documentUrl values may be rendered as links, so the only thing rejected is a value a
 * browser could treat as a non-http(s) scheme (null/empty clears the field). After trimming:
 * - a backslash or ASCII control character is rejected, as is a protocol-relative `//host`;
 * - the scheme is detected the way browsers do (tab/newline/CR stripped from the whole
 *   string, leading C0 controls and spaces stripped): a leading `[A-Za-z][A-Za-z0-9+.-]*:`
 *   is a scheme, which must be http: or https: and parse as a URL;
 * - without a scheme the value is a relative reference and is accepted, so legacy stored
 *   values (`certs/2024.pdf`, `www.example.com/x.pdf`) and file names that contain a colon
 *   (`uploads/ISM: Annual.pdf`, which CertificateCreate.tsx submits) stay re-submittable.
 */
export const validateDocumentUrl = (maxLength: number) => {
    return body('documentUrl')
        .optional({ nullable: true })
        .isString()
        .withMessage('documentUrl must be a string')
        .bail()
        .trim()
        .isLength({ max: maxLength })
        .withMessage(`documentUrl must be at most ${maxLength} characters`)
        .bail()
        .custom((value: string) => {
            if (value === '') return true;
            // eslint-disable-next-line no-control-regex
            if (/[\\\u0000-\u001f\u007f]/.test(value) || value.startsWith('//')) return false;
            // eslint-disable-next-line no-control-regex
            const browserView = value.replace(/[\t\n\r]/g, '').replace(/^[\u0000-\u0020]+/, '');
            const scheme = /^([A-Za-z][A-Za-z0-9+.-]*):/.exec(browserView);
            if (!scheme) return true;
            return /^https?$/i.test(scheme[1]) && URL.canParse(browserView);
        })
        .withMessage('documentUrl must be an http or https URL');
};

export const validatePositiveInt = (field: string) => {
    return body(field)
        .optional({ values: 'falsy' })
        .isInt({ min: 1 })
        .withMessage(`${field} must be a positive integer`)
        .toInt();
};

export const validatePagination = [
    query('page')
        .optional({ values: 'falsy' })
        .isInt({ min: 1 })
        .withMessage('page must be a positive integer')
        .toInt(),
    query('limit')
        .optional({ values: 'falsy' })
        .isInt({ min: 1, max: 100 })
        .withMessage('limit must be between 1 and 100')
        .toInt()
];

// Facility validations (eski Vessel)
export const validateFacilityCreate = [
    validateRequiredString('name'),
    validateOptionalString('identifier', 100),
    validateOptionalString('flag', 100),
    body('facilityTypeId')
        .optional({ values: 'falsy' })
        .isUUID()
        .withMessage('facilityTypeId must be a valid UUID')
];

export const validateFacilityUpdate = [
    validateOptionalString('name'),
    validateOptionalString('identifier', 100),
    validateOptionalString('flag', 100),
    body('facilityTypeId')
        .optional({ values: 'falsy' })
        .isUUID()
        .withMessage('facilityTypeId must be a valid UUID'),
    body('isActive')
        .optional({ values: 'falsy' })
        .isBoolean()
        .withMessage('isActive must be a boolean')
];

// Runtime copy of SYSTEM_KINDS from shared/types: the backend cannot resolve the shared source at
// runtime (only its built dist), and shared/dist is stale in some trees. systemKind.test.ts keeps them equal.
export const SYSTEM_KINDS: readonly string[] = [
    'dizel', 'jenset', 'motor', 'disli', 'pompa', 'yangin', 'kompresor', 'separator', 'dtank', 'ytank',
    'esanjor', 'kazan', 'chiller', 'ahu', 'pano', 'trafo', 'nasel', 'konveyor', 'palanga',
];

// Only null, undefined and '' mean "no kind" (the routes store them as null); 0 or false must not clear it.
const validateSystemKind = () => body('kind')
    .optional({ values: 'null' })
    .custom((value) => value === '' || (typeof value === 'string' && SYSTEM_KINDS.includes(value)))
    .withMessage('kind must be one of the known system kinds');

// System validations
export const validateSystemCreate = [
    validateRequiredString('name'),
    validateOptionalString('description', 1000),
    validateUUID('facilityId', 'body'),
    validateSystemKind()
];

export const validateSystemUpdate = [
    validateOptionalString('name'),
    validateOptionalString('description', 1000),
    validateSystemKind()
];

// 100 years: a larger interval makes the next due date unrepresentable (Invalid Date).
export const MAX_INTERVAL_DAYS = 36_500;
export const MAX_INTERVAL_HOURS = 876_000;

// Part validations (artÄ±k systemId'ye baÄŸlÄ±)
export const validatePartCreate = [
    validateRequiredString('name'),
    validateOptionalString('partNumber', 100),
    validateOptionalString('description', 1000),
    body('criticality')
        .optional({ values: 'falsy' })
        .isIn(['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'])
        .withMessage('criticality must be LOW, MEDIUM, HIGH, or CRITICAL'),
    body('maintenanceIntervalDays')
        .optional({ values: 'falsy' })
        .isInt({ min: 1 })
        .withMessage('maintenanceIntervalDays must be a positive integer')
        .bail()
        .isInt({ max: MAX_INTERVAL_DAYS })
        .withMessage(`maintenanceIntervalDays must be ${MAX_INTERVAL_DAYS} or less`)
        .toInt(),
    body('warningDaysBefore')
        .optional({ values: 'falsy' })
        .isInt({ min: 1 })
        .withMessage('warningDaysBefore must be a positive integer')
        .toInt(),
    // Running Hours fields
    body('runningHoursEnabled')
        .optional({ values: 'falsy' })
        .isBoolean()
        .toBoolean()
        .withMessage('runningHoursEnabled must be a boolean'),
    body('currentRunningHours')
        .optional({ values: 'falsy' })
        .isFloat({ min: 0 })
        .toFloat()
        .withMessage('currentRunningHours must be a non-negative number'),
    body('maintenanceIntervalHours')
        .optional({ values: 'falsy' })
        .isFloat({ min: 1 })
        .toFloat()
        .withMessage('maintenanceIntervalHours must be a positive number')
        .bail()
        .isFloat({ max: MAX_INTERVAL_HOURS })
        .withMessage(`maintenanceIntervalHours must be ${MAX_INTERVAL_HOURS} or less`),
    body('warningHoursBefore')
        .optional({ values: 'falsy' })
        .isFloat({ min: 0 })
        .toFloat()
        .withMessage('warningHoursBefore must be a non-negative number'),
    // Substitute Part fields
    validateOptionalString('substitutePartNumber', 100),
    validateOptionalString('substitutePartNote', 1000),
    ...validatePartLastMaintenance(),
    validateUUID('systemId', 'body')
];

// Existing equipment is entered with its real maintenance state; a day of slack covers client time zones.
function validatePartLastMaintenance() {
    return [
        body('lastMaintenanceDate')
            .optional({ values: 'falsy' })
            .isISO8601()
            .withMessage('lastMaintenanceDate must be a valid date')
            .bail()
            .custom((value: string) => new Date(value).getTime() <= Date.now() + 24 * 60 * 60 * 1000)
            .withMessage('lastMaintenanceDate cannot be in the future'),
        body('lastMaintenanceHours')
            .optional({ values: 'null' })
            .isFloat({ min: 0 })
            .withMessage('lastMaintenanceHours must be a non-negative number')
            .toFloat(),
    ];
}

export const validatePartUpdate = [
    validateOptionalString('name'),
    validateOptionalString('partNumber', 100),
    validateOptionalString('description', 1000),
    body('criticality')
        .optional({ values: 'falsy' })
        .isIn(['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'])
        .withMessage('criticality must be LOW, MEDIUM, HIGH, or CRITICAL'),
    body('maintenanceIntervalDays')
        .optional({ values: 'falsy' })
        .isInt({ min: 1 })
        .withMessage('maintenanceIntervalDays must be a positive integer')
        .bail()
        .isInt({ max: MAX_INTERVAL_DAYS })
        .withMessage(`maintenanceIntervalDays must be ${MAX_INTERVAL_DAYS} or less`)
        .toInt(),
    body('warningDaysBefore')
        .optional({ values: 'falsy' })
        .isInt({ min: 1 })
        .withMessage('warningDaysBefore must be a positive integer')
        .toInt(),
    // Running Hours fields
    body('runningHoursEnabled')
        .optional({ values: 'falsy' })
        .isBoolean()
        .withMessage('runningHoursEnabled must be a boolean'),
    body('currentRunningHours')
        .optional({ values: 'falsy' })
        .isFloat({ min: 0 })
        .withMessage('currentRunningHours must be a non-negative number'),
    body('maintenanceIntervalHours')
        .optional({ values: 'falsy' })
        .isFloat({ min: 1 })
        .withMessage('maintenanceIntervalHours must be a positive number')
        .bail()
        .isFloat({ max: MAX_INTERVAL_HOURS })
        .withMessage(`maintenanceIntervalHours must be ${MAX_INTERVAL_HOURS} or less`),
    body('warningHoursBefore')
        .optional({ values: 'falsy' })
        .isFloat({ min: 0 })
        .withMessage('warningHoursBefore must be a non-negative number'),
    // Substitute Part fields
    validateOptionalString('substitutePartNumber', 100),
    validateOptionalString('substitutePartNote', 1000),
    ...validatePartLastMaintenance(),
    body('expectedVersion')
        .isInt({ min: 1, max: 2_147_483_646 })
        .withMessage('expectedVersion must be a positive integer')
        .toInt(),
];

// Maintenance validations
export const validateMaintenanceCreate = [
    validateUUID('partId', 'body'),
    body('performedDate')
        .notEmpty()
        .withMessage('performedDate is required')
        .isISO8601()
        .withMessage('performedDate must be a valid date'),
    validateOptionalString('performedTime', 5),
    body('workDescription')
        .trim()
        .notEmpty()
        .withMessage('workDescription is required')
        .isLength({ max: 5000 })
        .withMessage('workDescription must be at most 5000 characters'),
    validateOptionalString('notes', 2000),
    body('maintenanceTypeId')
        .optional({ values: 'falsy' })
        .isUUID()
        .withMessage('maintenanceTypeId must be a valid UUID'),
    body('runningHoursReading')
        .optional({ values: 'falsy' })
        .isFloat({ min: 0 })
        .withMessage('runningHoursReading must be a non-negative number')
];

export const validateMaintenanceReview = [
    body('status')
        .notEmpty()
        .withMessage('status is required')
        .isIn(['APPROVED', 'REJECTED'])
        .withMessage('status must be APPROVED or REJECTED'),
    validateOptionalString('reviewComment', 1000)
];

export const validateMaintenanceUpdate = [
    body('performedDate')
        .optional({ values: 'falsy' })
        .isISO8601()
        .withMessage('performedDate must be a valid date'),
    validateOptionalString('performedTime', 5),
    body('workDescription')
        .optional({ values: 'falsy' })
        .trim()
        .notEmpty()
        .withMessage('workDescription cannot be empty')
        .isLength({ max: 5000 })
        .withMessage('workDescription must be at most 5000 characters'),
    validateOptionalString('notes', 2000),
    body('maintenanceTypeId')
        .optional({ values: 'falsy' })
        .isUUID()
        .withMessage('maintenanceTypeId must be a valid UUID')
];

// Inventory validations. These deliberately avoid express-validator's numeric
// coercion: quantities are canonical decimal strings while versions are JSON integers.
const INT_MAX = 2_147_483_647;
const INVENTORY_CREATE_FIELDS = new Set([
    'name', 'partNumber', 'description', 'unit', 'minimumStock', 'location', 'supplierId', 'facilityId',
]);
const INVENTORY_UPDATE_FIELDS = new Set([
    'name', 'partNumber', 'description', 'unit', 'minimumStock', 'location', 'supplierId', 'expectedVersion',
]);
const INVENTORY_CATALOG_FIELDS = new Set([
    'name', 'partNumber', 'description', 'unit', 'minimumStock', 'location', 'supplierId',
]);

const exactBody = (allowed: Set<string>) => body().custom((value) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('body must be an object');
    if (Object.keys(value).some((field) => !allowed.has(field))) throw new Error('body contains unsupported fields');
    return true;
});
const jsonInt = (field: string, min: number, max: number, optional = false) => {
    let validator = body(field);
    if (optional) validator = validator.optional();
    return validator.custom((value) => {
        if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) {
            throw new Error(`${field} must be a JSON integer between ${min} and ${max}`);
        }
        return true;
    });
};
const canonicalStockDecimal = (field: string, optional = false) => {
    let validator = body(field);
    if (optional) validator = validator.optional({ values: 'undefined' });
    return validator.custom((value) => {
        try {
            parseStockDecimalString(value);
            return true;
        } catch {
            throw new Error(`${field} must be a canonical non-negative decimal quantity`);
        }
    });
};
const optionalNullableUuid = (field: string) => body(field).optional().custom((value) => {
    if (value === null) return true;
    if (typeof value !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)) {
        throw new Error(`${field} must be null or a valid UUID`);
    }
    return true;
});
const catalogString = (
    field: string,
    max: number,
    options: { required?: boolean; nullable?: boolean; nonEmpty?: boolean } = {},
) => {
    let validator = body(field);
    if (!options.required) validator = validator.optional();
    return validator.custom((value) => {
        if (value === null && options.nullable) return true;
        if (typeof value !== 'string') throw new Error(`${field} must be a string`);
        const trimmed = value.trim();
        if ((options.required || options.nonEmpty) && trimmed.length === 0) throw new Error(`${field} cannot be empty`);
        if (trimmed.length > max) throw new Error(`${field} must be at most ${max} characters`);
        return true;
    });
};

export const validateInventoryItemCreate = [
    exactBody(INVENTORY_CREATE_FIELDS),
    catalogString('name', 255, { required: true }),
    catalogString('partNumber', 100, { nullable: true }),
    catalogString('description', 1000, { nullable: true }),
    catalogString('unit', 50, { nonEmpty: true }),
    canonicalStockDecimal('minimumStock', true),
    catalogString('location', 255, { nullable: true }),
    optionalNullableUuid('supplierId'),
    validateUUID('facilityId', 'body'),
];

export const validateInventoryItemUpdate = [
    exactBody(INVENTORY_UPDATE_FIELDS),
    body().custom((value) => {
        if (!Object.keys(value).some((field) => INVENTORY_CATALOG_FIELDS.has(field))) {
            throw new Error('at least one catalog field is required');
        }
        return true;
    }),
    catalogString('name', 255, { nonEmpty: true }),
    catalogString('partNumber', 100, { nullable: true }),
    catalogString('description', 1000, { nullable: true }),
    catalogString('unit', 50, { nonEmpty: true }),
    canonicalStockDecimal('minimumStock', true),
    catalogString('location', 255, { nullable: true }),
    optionalNullableUuid('supplierId'),
    jsonInt('expectedVersion', 1, INT_MAX),
];

const ADJUSTMENT_BASE_FIELDS = ['type', 'reason', 'expectedVersion', 'idempotencyKey'];
export const validateInventoryAdjustment = [
    body().custom((value) => {
        if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('body must be an object');
        const allowedTypes = ['RESTOCK', 'REMOVE', 'COUNT_CORRECTION'];
        if (!allowedTypes.includes(value.type)) throw new Error('unsupported inventory operation');
        const allowed = new Set([...ADJUSTMENT_BASE_FIELDS, value.type === 'COUNT_CORRECTION' ? 'newQuantity' : 'quantity']);
        if (Object.keys(value).some((field) => !allowed.has(field))) throw new Error('body contains unsupported fields');
        const amount = value.type === 'COUNT_CORRECTION' ? value.newQuantity : value.quantity;
        try {
            if (value.type === 'COUNT_CORRECTION') {
                parseStockDecimalString(amount);
            } else {
                parseQuantityDecimalString(amount);
            }
        } catch {
            throw new Error('inventory quantity must be a canonical decimal string');
        }
        if (typeof value.expectedVersion !== 'number' || !Number.isSafeInteger(value.expectedVersion)
            || value.expectedVersion < 1 || value.expectedVersion > INT_MAX) {
            throw new Error('expectedVersion is out of range');
        }
        if (typeof value.idempotencyKey !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value.idempotencyKey)) {
            throw new Error('idempotencyKey must be a UUID');
        }
        const reason = typeof value.reason === 'string' ? value.reason.trim() : '';
        if ((value.type === 'REMOVE' || value.type === 'COUNT_CORRECTION') && reason.length === 0) {
            throw new Error('reason is required');
        }
        if (value.reason !== undefined && (typeof value.reason !== 'string' || value.reason.trim().length > 1000)) {
            throw new Error('reason must be at most 1000 characters');
        }
        return true;
    }),
];

export const validateInventoryDelete = [
    exactBody(new Set(['expectedVersion'])),
    jsonInt('expectedVersion', 1, INT_MAX),
];

export const validateInventoryFacilityAssignment = [
    exactBody(new Set(['facilityId', 'expectedVersion', 'idempotencyKey', 'reason'])),
    validateUUID('facilityId', 'body'),
    jsonInt('expectedVersion', 1, INT_MAX),
    validateUUID('idempotencyKey', 'body'),
    body('reason').custom((value) => typeof value === 'string' && value.trim().length > 0 && value.trim().length <= 1000),
];

// Backward export retained for callers while the CP2 API accepts only commands.
export const validateStockMovement = validateInventoryAdjustment;

// FacilityType validations
export const validateFacilityTypeCreate = [
    validateRequiredString('name'),
    validateOptionalString('description', 500)
];

// Rank validations
export const validateRankCreate = [
    validateRequiredString('name'),
    body('level')
        .optional({ values: 'falsy' })
        .isInt({ min: 0 })
        .withMessage('level must be a non-negative integer')
        .toInt(),
    body('canApprove')
        .optional({ values: 'falsy' })
        .isBoolean()
        .withMessage('canApprove must be a boolean'),
    body('permissions').optional().isArray({ max: 200 })
        .withMessage('permissions must be an array with at most 200 entries'),
    body('permissions.*').optional().isString().isLength({ min: 1, max: 100 }),
];

// MaintenanceType validations
export const validateMaintenanceTypeCreate = [
    validateRequiredString('name'),
    validateOptionalString('description', 500),
    validateOptionalString('color', 20)
];

// Supplier validations
export const validateSupplierCreate = [
    validateRequiredString('name'),
    validateOptionalString('contactInfo', 500),
    body('email').optional({ values: 'falsy' }).isEmail().withMessage('email must be valid'),
    validateOptionalString('phone', 50),
    validateOptionalString('address', 500)
];

// Work Order validations
export const validateWorkOrderCreate = [
    validateRequiredString('title'),
    validateOptionalString('description', 5000),
    body('type')
        .optional({ values: 'falsy' })
        .isIn(['PLANNED', 'CORRECTIVE', 'EMERGENCY'])
        .withMessage('type must be PLANNED, CORRECTIVE, or EMERGENCY'),
    body('priority')
        .optional({ values: 'falsy' })
        .isIn(['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'])
        .withMessage('priority must be LOW, MEDIUM, HIGH, or CRITICAL'),
    body('scheduledDate')
        .optional({ values: 'falsy' })
        .isISO8601()
        .withMessage('scheduledDate must be a valid date'),
    body('dueDate')
        .optional({ values: 'falsy' })
        .isISO8601()
        .withMessage('dueDate must be a valid date'),
    body('estimatedHours')
        .optional({ values: 'falsy' })
        .isFloat({ min: 0 })
        .withMessage('estimatedHours must be a positive number'),
    body('facilityId')
        .optional({ values: 'falsy' })
        .isUUID()
        .withMessage('facilityId must be a valid UUID'),
    body('systemId')
        .optional({ values: 'falsy' })
        .isUUID()
        .withMessage('systemId must be a valid UUID'),
    body('partId')
        .optional({ values: 'falsy' })
        .isUUID()
        .withMessage('partId must be a valid UUID'),
    body('assignedToId')
        .optional({ values: 'falsy' })
        .isUUID()
        .withMessage('assignedToId must be a valid UUID'),
    validateOptionalString('notes', 2000)
];

export const validateWorkOrderUpdate = [
    validateOptionalString('title'),
    validateOptionalString('description', 5000),
    body('type')
        .optional({ values: 'falsy' })
        .isIn(['PLANNED', 'CORRECTIVE', 'EMERGENCY'])
        .withMessage('type must be PLANNED, CORRECTIVE, or EMERGENCY'),
    body('priority')
        .optional({ values: 'falsy' })
        .isIn(['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'])
        .withMessage('priority must be LOW, MEDIUM, HIGH, or CRITICAL'),
    body('scheduledDate')
        .optional({ values: 'falsy' })
        .isISO8601()
        .withMessage('scheduledDate must be a valid date'),
    body('dueDate')
        .optional({ values: 'falsy' })
        .isISO8601()
        .withMessage('dueDate must be a valid date'),
    body('estimatedHours')
        .optional({ values: 'falsy' })
        .isFloat({ min: 0 })
        .withMessage('estimatedHours must be a positive number'),
    validateOptionalString('notes', 2000)
];

export const validateWorkOrderStatusChange = [
    body('status')
        .notEmpty()
        .withMessage('status is required')
        .isIn(['DRAFT', 'OPEN', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED'])
        .withMessage('status must be DRAFT, OPEN, IN_PROGRESS, COMPLETED, or CANCELLED')
];

export const validateChecklistItem = [
    validateRequiredString('description')
];

// Work Order Complete validations
export const validateWorkOrderComplete = [
    body('version')
        .notEmpty()
        .withMessage('version is required for optimistic locking')
        .isInt({ min: 0 })
        .withMessage('version must be a non-negative integer')
        .toInt(),
    validateOptionalString('workDescription', 5000),
    validateOptionalString('notes', 2000),
    body('runningHoursReading')
        .optional()
        .isFloat({ min: 0 })
        .withMessage('runningHoursReading must be a non-negative number')
        .toFloat()
];

// Work Order Assign validations
export const validateWorkOrderAssign = [
    body('assignedToId')
        .notEmpty()
        .withMessage('assignedToId is required')
        .isUUID()
        .withMessage('assignedToId must be a valid UUID'),
    body('version')
        .optional({ values: 'falsy' })
        .isInt({ min: 0 })
        .withMessage('version must be a non-negative integer')
        .toInt()
];

// Rank update validations (all fields optional)
export const validateRankUpdate = [
    validateOptionalString('name'),
    body('level')
        .optional({ values: 'falsy' })
        .isInt({ min: 0 })
        .withMessage('level must be a non-negative integer')
        .toInt(),
    body('canApprove')
        .optional({ values: 'falsy' })
        .isBoolean()
        .withMessage('canApprove must be a boolean'),
    body('permissions')
        .optional({ values: 'falsy' })
        .isArray({ max: 200 })
        .withMessage('permissions must be an array with at most 200 entries'),
    body('permissions.*').optional().isString().isLength({ min: 1, max: 100 }),
    validateOptionalString('department', 100)
];

// Supplier update validations (all fields optional)
export const validateSupplierUpdate = [
    validateOptionalString('name'),
    validateOptionalString('contactInfo', 500),
    body('email').optional({ values: 'falsy' }).isEmail().withMessage('email must be valid'),
    validateOptionalString('phone', 50),
    validateOptionalString('address', 500)
];

// Facility type update validations
export const validateFacilityTypeUpdate = [
    validateOptionalString('name'),
    validateOptionalString('description', 500)
];

// Maintenance type update validations
export const validateMaintenanceTypeUpdate = [
    validateOptionalString('name'),
    validateOptionalString('description', 500),
    validateOptionalString('color', 20)
];

// Running Hours Log validations
export const validateRunningHoursLog = [
    body('reading')
        .notEmpty()
        .withMessage('reading is required')
        .isFloat({ min: 0 })
        .withMessage('reading must be a non-negative number'),
    validateOptionalString('notes', 1000),
    body('correction')
        .optional()
        .isBoolean({ strict: true })
        .withMessage('correction must be a boolean'),
    body('expectedCurrent')
        .optional()
        .isFloat({ min: 0 })
        .withMessage('expectedCurrent must be a non-negative number')
        .toFloat(),
];

// BOM (Bill of Materials) validations
const validateCanonicalQuantity = (field: string, required: boolean) => {
    const chain = body(field);
    if (required) {
        chain.notEmpty().withMessage(`${field} is required`);
    } else {
        chain.optional({ values: 'undefined' });
    }
    return chain.custom((value: unknown) => {
        try {
            parseQuantityDecimalString(value);
            return true;
        } catch {
            throw new Error(`${field} must be a canonical positive decimal quantity`);
        }
    });
};

export const validateBomCreate = [
    body('inventoryItemId')
        .notEmpty()
        .withMessage('inventoryItemId is required')
        .isUUID()
        .withMessage('inventoryItemId must be a valid UUID'),
    validateCanonicalQuantity('quantity', true),
    validateOptionalString('notes', 1000)
];

export const validateBomUpdate = [
    validateCanonicalQuantity('quantity', false),
    validateOptionalString('notes', 1000)
];

// Work Order Waiting Reason validations
export const ALLOWED_WAIT_REASON_CODES = [
    'WAITING_PART',
    'WAITING_CUSTOMER_APPROVAL',
    'WAITING_EXTERNAL_SERVICE',
    'WAITING_CAPACITY',
    'WAITING_OTHER'
] as const;

export const validateWaitingReason = [
    body('waitReasonCode')
        .optional({ values: 'falsy' })
        .isIn(ALLOWED_WAIT_REASON_CODES)
        .withMessage(`waitReasonCode must be one of: ${ALLOWED_WAIT_REASON_CODES.join(', ')}`),
    validateOptionalString('waitReasonNote', 1000)
];

// Hex color validation
export const validateHexColor = (field: string) =>
    body(field)
        .optional({ values: 'falsy' })
        .matches(/^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/)
        .withMessage(`${field} must be a valid hex color (#RGB or #RRGGBB)`);

// Branding update validations
export const validateBrandingUpdate = [
    validateHexColor('primaryColor'),
    validateHexColor('secondaryColor'),
    validateHexColor('accentColor'),
    validateOptionalString('appTitle', 100),
    body('supportEmail').optional({ values: 'falsy' }).isEmail().withMessage('supportEmail must be a valid email'),
    validateOptionalString('supportUrl', 500),
];

// API Key create validations
export const validateApiKeyCreate = [
    validateRequiredString('name', 100),
    body('permissions')
        .isArray({ min: 1, max: 20 })
        .withMessage('permissions must be a non-empty array'),
    body('permissions.*').isString().withMessage('permissions must contain strings'),
    body('facilityIds')
        .isArray({ min: 1, max: 100 })
        .withMessage('facilityIds must be a non-empty array'),
    body('facilityIds.*').isUUID().withMessage('facilityIds must contain UUIDs'),
    body('rateLimit')
        .optional({ values: 'falsy' })
        .isInt({ min: 1, max: 10000 })
        .withMessage('rateLimit must be between 1 and 10000')
        .toInt(),
    body('expiresAt')
        .optional({ values: 'falsy' })
        .isISO8601()
        .withMessage('expiresAt must be a valid date'),
];

// Webhook create validations
export const validateWebhookCreate = [
    body('url')
        .notEmpty()
        .withMessage('url is required')
        .isURL({ protocols: ['https'], require_protocol: true })
        .withMessage('url must be a valid HTTPS URL'),
    body('events')
        .isArray({ min: 1 })
        .withMessage('events must be a non-empty array'),
    validateOptionalString('secret', 200),
];

// Repeat Issue Check query validations
export const validateRepeatCheck = [
    query('partId')
        .notEmpty()
        .withMessage('partId is required')
        .isUUID()
        .withMessage('partId must be a valid UUID'),
    query('title')
        .notEmpty()
        .withMessage('title is required')
        .trim()
        .isLength({ min: 1, max: 255 })
        .withMessage('title must be between 1 and 255 characters'),
    query('days')
        .optional({ values: 'falsy' })
        .isInt({ min: 1, max: 365 })
        .withMessage('days must be between 1 and 365')
        .toInt()
];

// Certificate Class Society enum values
export const CLASS_SOCIETY_VALUES = [
    'DNV',
    'LLOYDS_REGISTER',
    'BUREAU_VERITAS',
    'ABS',
    'NIPPON_KAIJI',
    'CCS',
    'RINA',
    'KOREAN_REGISTER',
    'INDIAN_REGISTER',
    'TURKISH_LLOYD',
    'OTHER'
] as const;

// Certificate category enum values
export const CERTIFICATE_CATEGORIES = [
    'statutory',
    'class',
    'flag_state',
    'p_and_i'
] as const;

// Certificate create validations
export const validateCertificateCreate = [
    validateRequiredString('name', 255),
    validateOptionalString('certificateNo', 100),
    body('category')
        .optional({ values: 'falsy' })
        .isIn(CERTIFICATE_CATEGORIES)
        .withMessage(`category must be one of: ${CERTIFICATE_CATEGORIES.join(', ')}`),
    validateRequiredString('issuedBy', 255),
    body('classSociety')
        .optional({ values: 'falsy' })
        .isIn(CLASS_SOCIETY_VALUES)
        .withMessage(`classSociety must be one of: ${CLASS_SOCIETY_VALUES.join(', ')}`),
    body('issuedDate')
        .notEmpty()
        .withMessage('issuedDate is required')
        .isISO8601()
        .withMessage('issuedDate must be a valid date'),
    body('expiryDate')
        .notEmpty()
        .withMessage('expiryDate is required')
        .isISO8601()
        .withMessage('expiryDate must be a valid date'),
    body('lastEndorsement')
        .optional({ values: 'falsy' })
        .isISO8601()
        .withMessage('lastEndorsement must be a valid date'),
    body('nextEndorsement')
        .optional({ values: 'falsy' })
        .isISO8601()
        .withMessage('nextEndorsement must be a valid date'),
    validateOptionalString('notes', 2000),
    validateUUID('facilityId', 'body'),
    validateDocumentUrl(1000),
];

// Certificate update validations
export const validateCertificateUpdate = [
    validateOptionalString('name', 255),
    validateOptionalString('certificateNo', 100),
    body('category')
        .optional({ values: 'falsy' })
        .isIn(CERTIFICATE_CATEGORIES)
        .withMessage(`category must be one of: ${CERTIFICATE_CATEGORIES.join(', ')}`),
    validateOptionalString('issuedBy', 255),
    body('classSociety')
        .optional({ nullable: true })
        .isIn(CLASS_SOCIETY_VALUES)
        .withMessage(`classSociety must be one of: ${CLASS_SOCIETY_VALUES.join(', ')}`),
    body('issuedDate')
        .optional({ values: 'falsy' })
        .isISO8601()
        .withMessage('issuedDate must be a valid date'),
    body('expiryDate')
        .optional({ values: 'falsy' })
        .isISO8601()
        .withMessage('expiryDate must be a valid date'),
    body('lastEndorsement')
        .optional({ nullable: true })
        .isISO8601()
        .withMessage('lastEndorsement must be a valid date'),
    body('nextEndorsement')
        .optional({ nullable: true })
        .isISO8601()
        .withMessage('nextEndorsement must be a valid date'),
    validateOptionalString('notes', 2000),
    body('facilityId')
        .optional({ values: 'falsy' })
        .isUUID()
        .withMessage('facilityId must be a valid UUID'),
    validateDocumentUrl(1000),
];
