import { body, param, query } from 'express-validator';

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

// System validations
export const validateSystemCreate = [
    validateRequiredString('name'),
    validateOptionalString('description', 1000),
    validateUUID('facilityId', 'body')
];

export const validateSystemUpdate = [
    validateOptionalString('name'),
    validateOptionalString('description', 1000)
];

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
        .withMessage('maintenanceIntervalHours must be a positive number'),
    body('warningHoursBefore')
        .optional({ values: 'falsy' })
        .isFloat({ min: 0 })
        .toFloat()
        .withMessage('warningHoursBefore must be a non-negative number'),
    // Substitute Part fields
    validateOptionalString('substitutePartNumber', 100),
    validateOptionalString('substitutePartNote', 1000),
    validateUUID('systemId', 'body')
];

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
        .withMessage('maintenanceIntervalHours must be a positive number'),
    body('warningHoursBefore')
        .optional({ values: 'falsy' })
        .isFloat({ min: 0 })
        .withMessage('warningHoursBefore must be a non-negative number'),
    // Substitute Part fields
    validateOptionalString('substitutePartNumber', 100),
    validateOptionalString('substitutePartNote', 1000)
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

// Inventory validations
export const validateInventoryItemCreate = [
    validateRequiredString('name'),
    validateOptionalString('partNumber', 100),
    validateOptionalString('description', 1000),
    validateOptionalString('unit', 50),
    body('currentStock')
        .optional({ values: 'falsy' })
        .isInt({ min: 0 })
        .withMessage('currentStock must be a non-negative integer')
        .toInt(),
    body('minimumStock')
        .optional({ values: 'falsy' })
        .isInt({ min: 0 })
        .withMessage('minimumStock must be a non-negative integer')
        .toInt(),
    validateOptionalString('location'),
    body('supplierId')
        .optional({ values: 'falsy' })
        .isUUID()
        .withMessage('supplierId must be a valid UUID')
];

export const validateInventoryItemUpdate = [
    validateOptionalString('name'),
    validateOptionalString('partNumber', 100),
    validateOptionalString('description', 1000),
    validateOptionalString('unit', 50),
    body('minimumStock')
        .optional({ values: 'falsy' })
        .isInt({ min: 0 })
        .withMessage('minimumStock must be a non-negative integer')
        .toInt(),
    validateOptionalString('location'),
    body('supplierId')
        .optional({ values: 'falsy' })
        .isUUID()
        .withMessage('supplierId must be a valid UUID')
];

export const validateStockMovement = [
    body('type')
        .notEmpty()
        .isIn(['IN', 'OUT', 'TRANSFER', 'ADJUSTMENT'])
        .withMessage('type must be IN, OUT, TRANSFER, or ADJUSTMENT'),
    body('quantity')
        .notEmpty()
        .isInt({ min: 1 })
        .withMessage('quantity must be a positive integer')
        .toInt(),
    body('expectedVersion')
        .notEmpty()
        .withMessage('expectedVersion is required for optimistic locking')
        .isInt({ min: 0 })
        .withMessage('expectedVersion must be a non-negative integer')
        .toInt(),
    validateOptionalString('reason', 1000),
    body('maintenanceRecordId')
        .optional({ values: 'falsy' })
        .isUUID()
        .withMessage('maintenanceRecordId must be a valid UUID')
];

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
    validateOptionalString('notes', 2000)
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
    validateOptionalString('notes', 1000)
];

// BOM (Bill of Materials) validations
export const validateBomCreate = [
    body('inventoryItemId')
        .notEmpty()
        .withMessage('inventoryItemId is required')
        .isUUID()
        .withMessage('inventoryItemId must be a valid UUID'),
    body('quantity')
        .notEmpty()
        .withMessage('quantity is required')
        .isInt({ min: 1 })
        .withMessage('quantity must be a positive integer')
        .toInt(),
    validateOptionalString('notes', 1000)
];

export const validateBomUpdate = [
    body('quantity')
        .optional({ values: 'falsy' })
        .isInt({ min: 1 })
        .withMessage('quantity must be a positive integer')
        .toInt(),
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
        .optional()
        .isArray()
        .withMessage('permissions must be an array'),
    body('rateLimit')
        .optional({ values: 'falsy' })
        .isInt({ min: 1, max: 100000 })
        .withMessage('rateLimit must be between 1 and 100000')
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
    validateOptionalString('documentUrl', 1000),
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
    body('documentUrl')
        .optional({ nullable: true })
        .isString()
        .isLength({ max: 1000 })
        .withMessage('documentUrl must be at most 1000 characters'),
];
