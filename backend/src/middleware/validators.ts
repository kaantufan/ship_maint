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
        .optional({ values: 'null' })
        .trim()
        .isLength({ max: maxLength })
        .withMessage(`${field} must be at most ${maxLength} characters`);
};

export const validatePositiveInt = (field: string) => {
    return body(field)
        .optional()
        .isInt({ min: 1 })
        .withMessage(`${field} must be a positive integer`)
        .toInt();
};

export const validatePagination = [
    query('page')
        .optional()
        .isInt({ min: 1 })
        .withMessage('page must be a positive integer')
        .toInt(),
    query('limit')
        .optional()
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
        .optional()
        .isUUID()
        .withMessage('facilityTypeId must be a valid UUID')
];

export const validateFacilityUpdate = [
    validateOptionalString('name'),
    validateOptionalString('identifier', 100),
    validateOptionalString('flag', 100),
    body('facilityTypeId')
        .optional({ values: 'null' })
        .isUUID()
        .withMessage('facilityTypeId must be a valid UUID'),
    body('isActive')
        .optional()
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

// Part validations (artık systemId'ye bağlı)
export const validatePartCreate = [
    validateRequiredString('name'),
    validateOptionalString('partNumber', 100),
    validateOptionalString('description', 1000),
    body('criticality')
        .optional()
        .isIn(['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'])
        .withMessage('criticality must be LOW, MEDIUM, HIGH, or CRITICAL'),
    body('maintenanceIntervalDays')
        .optional()
        .isInt({ min: 1 })
        .withMessage('maintenanceIntervalDays must be a positive integer')
        .toInt(),
    body('warningDaysBefore')
        .optional()
        .isInt({ min: 1 })
        .withMessage('warningDaysBefore must be a positive integer')
        .toInt(),
    validateUUID('systemId', 'body')
];

export const validatePartUpdate = [
    validateOptionalString('name'),
    validateOptionalString('partNumber', 100),
    validateOptionalString('description', 1000),
    body('criticality')
        .optional()
        .isIn(['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'])
        .withMessage('criticality must be LOW, MEDIUM, HIGH, or CRITICAL'),
    body('maintenanceIntervalDays')
        .optional()
        .isInt({ min: 1 })
        .withMessage('maintenanceIntervalDays must be a positive integer')
        .toInt(),
    body('warningDaysBefore')
        .optional()
        .isInt({ min: 1 })
        .withMessage('warningDaysBefore must be a positive integer')
        .toInt()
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
        .optional()
        .isUUID()
        .withMessage('maintenanceTypeId must be a valid UUID')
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
        .optional()
        .isISO8601()
        .withMessage('performedDate must be a valid date'),
    validateOptionalString('performedTime', 5),
    body('workDescription')
        .optional()
        .trim()
        .notEmpty()
        .withMessage('workDescription cannot be empty')
        .isLength({ max: 5000 })
        .withMessage('workDescription must be at most 5000 characters'),
    validateOptionalString('notes', 2000)
];

// Inventory validations
export const validateInventoryItemCreate = [
    validateRequiredString('name'),
    validateOptionalString('partNumber', 100),
    validateOptionalString('description', 1000),
    validateOptionalString('unit', 50),
    body('currentStock')
        .optional()
        .isInt({ min: 0 })
        .withMessage('currentStock must be a non-negative integer')
        .toInt(),
    body('minimumStock')
        .optional()
        .isInt({ min: 0 })
        .withMessage('minimumStock must be a non-negative integer')
        .toInt(),
    validateOptionalString('location'),
    body('supplierId')
        .optional()
        .isUUID()
        .withMessage('supplierId must be a valid UUID')
];

export const validateInventoryItemUpdate = [
    validateOptionalString('name'),
    validateOptionalString('partNumber', 100),
    validateOptionalString('description', 1000),
    validateOptionalString('unit', 50),
    body('minimumStock')
        .optional()
        .isInt({ min: 0 })
        .withMessage('minimumStock must be a non-negative integer')
        .toInt(),
    validateOptionalString('location'),
    body('supplierId')
        .optional({ values: 'null' })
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
    validateOptionalString('reason', 1000),
    body('maintenanceRecordId')
        .optional()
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
        .optional()
        .isInt({ min: 0 })
        .withMessage('level must be a non-negative integer')
        .toInt(),
    body('canApprove')
        .optional()
        .isBoolean()
        .withMessage('canApprove must be a boolean')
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
    body('email').optional().isEmail().withMessage('email must be valid'),
    validateOptionalString('phone', 50),
    validateOptionalString('address', 500)
];

// Work Order validations
export const validateWorkOrderCreate = [
    validateRequiredString('title'),
    validateOptionalString('description', 5000),
    body('type')
        .optional()
        .isIn(['PLANNED', 'CORRECTIVE', 'EMERGENCY'])
        .withMessage('type must be PLANNED, CORRECTIVE, or EMERGENCY'),
    body('priority')
        .optional()
        .isIn(['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'])
        .withMessage('priority must be LOW, MEDIUM, HIGH, or CRITICAL'),
    body('scheduledDate')
        .optional()
        .isISO8601()
        .withMessage('scheduledDate must be a valid date'),
    body('dueDate')
        .optional()
        .isISO8601()
        .withMessage('dueDate must be a valid date'),
    body('estimatedHours')
        .optional()
        .isFloat({ min: 0 })
        .withMessage('estimatedHours must be a positive number'),
    body('facilityId')
        .optional()
        .isUUID()
        .withMessage('facilityId must be a valid UUID'),
    body('systemId')
        .optional()
        .isUUID()
        .withMessage('systemId must be a valid UUID'),
    body('partId')
        .optional()
        .isUUID()
        .withMessage('partId must be a valid UUID'),
    body('assignedToId')
        .optional()
        .isUUID()
        .withMessage('assignedToId must be a valid UUID'),
    validateOptionalString('notes', 2000)
];

export const validateWorkOrderUpdate = [
    validateOptionalString('title'),
    validateOptionalString('description', 5000),
    body('type')
        .optional()
        .isIn(['PLANNED', 'CORRECTIVE', 'EMERGENCY'])
        .withMessage('type must be PLANNED, CORRECTIVE, or EMERGENCY'),
    body('priority')
        .optional()
        .isIn(['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'])
        .withMessage('priority must be LOW, MEDIUM, HIGH, or CRITICAL'),
    body('scheduledDate')
        .optional({ values: 'null' })
        .isISO8601()
        .withMessage('scheduledDate must be a valid date'),
    body('dueDate')
        .optional({ values: 'null' })
        .isISO8601()
        .withMessage('dueDate must be a valid date'),
    body('estimatedHours')
        .optional({ values: 'null' })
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
