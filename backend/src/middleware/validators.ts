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

// Vessel validations
export const validateVesselCreate = [
    validateRequiredString('name'),
    body('imoNumber')
        .trim()
        .notEmpty()
        .withMessage('IMO number is required')
        .matches(/^\d{7}$/)
        .withMessage('IMO number must be exactly 7 digits'),
    validateOptionalString('flag', 100),
    validateOptionalString('vesselType', 100)
];

export const validateVesselUpdate = [
    validateOptionalString('name'),
    body('imoNumber')
        .optional()
        .trim()
        .matches(/^\d{7}$/)
        .withMessage('IMO number must be exactly 7 digits'),
    validateOptionalString('flag', 100),
    validateOptionalString('vesselType', 100),
    body('isActive')
        .optional()
        .isBoolean()
        .withMessage('isActive must be a boolean')
];

// System validations
export const validateSystemCreate = [
    validateRequiredString('name'),
    validateOptionalString('description', 1000),
    validateUUID('vesselId', 'body')
];

export const validateSystemUpdate = [
    validateOptionalString('name'),
    validateOptionalString('description', 1000)
];

// Machine validations
export const validateMachineCreate = [
    validateRequiredString('name'),
    validateOptionalString('manufacturer'),
    validateOptionalString('model'),
    validateOptionalString('serialNumber'),
    validateOptionalString('description', 1000),
    validateUUID('systemId', 'body')
];

export const validateMachineUpdate = [
    validateOptionalString('name'),
    validateOptionalString('manufacturer'),
    validateOptionalString('model'),
    validateOptionalString('serialNumber'),
    validateOptionalString('description', 1000)
];

// Part validations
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
    validateUUID('machineId', 'body')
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
    validateOptionalString('notes', 2000)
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
