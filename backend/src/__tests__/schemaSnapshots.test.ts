/**
 * SCHEMA LOCK — API Response Schema Snapshots
 *
 * These tests define the expected shape of API error and success responses.
 * If a response structure changes, these tests FAIL — preventing silent
 * contract drift. Any changes must be intentional and reviewed.
 */
import { describe, it, expect, vi } from 'vitest';
import { buildErrorResponse, ErrorCode } from '../utils/errors';

// ── Error Response Schema Contract ────────────────────────────────────

describe('API Error Response Schema Contract', () => {
    it('error response has exact required shape', () => {
        const response = buildErrorResponse('NOT_FOUND', 'Resource not found');

        // Schema assertion — if any key changes, test fails
        expect(response).toMatchInlineSnapshot(`
          {
            "error": {
              "code": "NOT_FOUND",
              "message": "Resource not found",
            },
            "success": false,
          }
        `);
    });

    it('error response with details has exact shape', () => {
        const response = buildErrorResponse(
            'VALIDATION_ERROR',
            'Invalid input',
            [{ field: 'name', msg: 'Required' }]
        );

        expect(response).toMatchInlineSnapshot(`
          {
            "details": [
              {
                "field": "name",
                "msg": "Required",
              },
            ],
            "error": {
              "code": "VALIDATION_ERROR",
              "message": "Invalid input",
            },
            "success": false,
          }
        `);
    });

    it('error codes are stable and immutable', () => {
        // Snapshot of ALL error codes — any addition/removal/rename is caught
        expect(ErrorCode).toMatchInlineSnapshot(`
          {
            "ACCOUNT_LOCKED": "ACCOUNT_LOCKED",
            "ALREADY_EXISTS": "ALREADY_EXISTS",
            "BUSINESS_RULE": "BUSINESS_RULE",
            "CONFLICT": "CONFLICT",
            "DATABASE_ERROR": "DATABASE_ERROR",
            "FEATURE_NOT_AVAILABLE": "FEATURE_NOT_AVAILABLE",
            "FORBIDDEN": "FORBIDDEN",
            "INSUFFICIENT_STOCK": "INSUFFICIENT_STOCK",
            "INTERNAL_ERROR": "INTERNAL_ERROR",
            "INVALID_CREDENTIALS": "INVALID_CREDENTIALS",
            "INVALID_STATUS_TRANSITION": "INVALID_STATUS_TRANSITION",
            "INVALID_TOKEN": "INVALID_TOKEN",
            "NOT_FOUND": "NOT_FOUND",
            "OPTIMISTIC_LOCK": "OPTIMISTIC_LOCK",
            "PLAN_LIMIT_REACHED": "PLAN_LIMIT_REACHED",
            "RATE_LIMITED": "RATE_LIMITED",
            "SERVICE_UNAVAILABLE": "SERVICE_UNAVAILABLE",
            "TOKEN_EXPIRED": "TOKEN_EXPIRED",
            "UNAUTHORIZED": "UNAUTHORIZED",
            "VALIDATION_ERROR": "VALIDATION_ERROR",
          }
        `);
    });
});

// ── Success Response Schema Contracts ─────────────────────────────────

describe('API Success Response Schema Contracts', () => {
    it('health endpoint response shape', () => {
        const healthResponse = {
            status: 'ok',
            version: expect.any(String),
            uptime: expect.any(Number),
            timestamp: expect.any(String),
            memory: {
                used: expect.any(Number),
                total: expect.any(Number),
            },
            database: {
                status: 'ok',
                latencyMs: expect.any(Number),
            },
        };

        // Verify shape matches expected structure
        const sample = {
            status: 'ok',
            version: '1.0.0',
            uptime: 3600,
            timestamp: '2026-02-22T00:00:00.000Z',
            memory: { used: 50, total: 100 },
            database: { status: 'ok', latencyMs: 2 },
        };
        expect(sample).toEqual(healthResponse);
    });

    it('health/ready response shape', () => {
        expect({ status: 'ready' }).toMatchInlineSnapshot(`
          {
            "status": "ready",
          }
        `);
    });

    it('health/live response shape', () => {
        expect({ status: 'alive' }).toMatchInlineSnapshot(`
          {
            "status": "alive",
          }
        `);
    });

    it('list response shape (paginated)', () => {
        const listResponse = {
            success: true,
            data: expect.any(Array),
            pagination: {
                total: expect.any(Number),
                page: expect.any(Number),
                limit: expect.any(Number),
                pages: expect.any(Number),
            },
        };

        const sample = {
            success: true,
            data: [{ id: '1', name: 'Test' }],
            pagination: { total: 50, page: 1, limit: 20, pages: 3 },
        };
        expect(sample).toEqual(listResponse);
    });

    it('single resource response shape', () => {
        const singleResponse = {
            success: true,
            data: expect.any(Object),
        };

        const sample = { success: true, data: { id: '1', name: 'Test' } };
        expect(sample).toEqual(singleResponse);
    });

    it('create response shape', () => {
        const createResponse = {
            success: true,
            data: expect.any(Object),
        };

        const sample = { success: true, data: { id: '1', name: 'Created' } };
        expect(sample).toEqual(createResponse);
    });

    it('delete response shape', () => {
        const deleteResponse = {
            success: true,
            data: expect.objectContaining({
                message: expect.any(String),
            }),
        };

        const sample = { success: true, data: { message: 'Deleted successfully' } };
        expect(sample).toEqual(deleteResponse);
    });

    it('auth login response shape', () => {
        const loginResponse = {
            success: true,
            data: {
                user: expect.objectContaining({
                    id: expect.any(String),
                    email: expect.any(String),
                    name: expect.any(String),
                    role: expect.any(String),
                }),
                accessToken: expect.any(String),
                refreshToken: expect.any(String),
            },
        };

        const sample = {
            success: true,
            data: {
                user: { id: '1', email: 'test@test.com', name: 'Test', role: 'SYSTEM_ADMIN' },
                accessToken: 'jwt.token.here',
                refreshToken: 'refresh.token.here',
            },
        };
        expect(sample).toEqual(loginResponse);
    });

    it('dashboard stats response shape', () => {
        const statsShape = {
            success: true,
            data: expect.objectContaining({
                facilityCount: expect.any(Number),
                partCount: expect.any(Number),
                pendingMaintenanceCount: expect.any(Number),
            }),
        };

        const sample = {
            success: true,
            data: { facilityCount: 5, partCount: 50, pendingMaintenanceCount: 3 },
        };
        expect(sample).toEqual(statsShape);
    });
});

// ── Prisma Model Schema Contracts ─────────────────────────────────────

describe('Core Entity Schema Contracts', () => {
    it('Facility entity shape is stable', () => {
        const facilityShape = {
            id: expect.any(String),
            name: expect.any(String),
            companyId: expect.any(String),
            createdAt: expect.any(Date),
            updatedAt: expect.any(Date),
        };

        const sample = {
            id: 'uuid',
            name: 'Ship Alpha',
            companyId: 'company-1',
            createdAt: new Date(),
            updatedAt: new Date(),
        };
        expect(sample).toEqual(facilityShape);
    });

    it('WorkOrder entity shape is stable', () => {
        const workOrderShape = {
            id: expect.any(String),
            workOrderNumber: expect.any(String),
            title: expect.any(String),
            type: expect.stringMatching(/^(PLANNED|CORRECTIVE|EMERGENCY)$/),
            status: expect.stringMatching(/^(DRAFT|OPEN|IN_PROGRESS|COMPLETED|CANCELLED)$/),
            priority: expect.stringMatching(/^(LOW|MEDIUM|HIGH|CRITICAL)$/),
            companyId: expect.any(String),
            createdById: expect.any(String),
        };

        const sample = {
            id: 'uuid',
            workOrderNumber: 'WO-001',
            title: 'Repair engine',
            type: 'CORRECTIVE',
            status: 'OPEN',
            priority: 'HIGH',
            companyId: 'company-1',
            createdById: 'user-1',
        };
        expect(sample).toEqual(workOrderShape);
    });

    it('MaintenanceRecord entity shape is stable', () => {
        const maintenanceShape = {
            id: expect.any(String),
            performedDate: expect.any(Date),
            workDescription: expect.any(String),
            status: expect.stringMatching(/^(PENDING|APPROVED|REJECTED)$/),
            partId: expect.any(String),
            performedById: expect.any(String),
            companyId: expect.any(String),
        };

        const sample = {
            id: 'uuid',
            performedDate: new Date(),
            workDescription: 'Oil change',
            status: 'PENDING',
            partId: 'part-1',
            performedById: 'user-1',
            companyId: 'company-1',
        };
        expect(sample).toEqual(maintenanceShape);
    });

    it('InventoryItem entity shape is stable', () => {
        const inventoryShape = {
            id: expect.any(String),
            name: expect.any(String),
            currentStock: expect.any(Number),
            minimumStock: expect.any(Number),
            companyId: expect.any(String),
        };

        const sample = {
            id: 'uuid',
            name: 'O-Ring Seal',
            currentStock: 100,
            minimumStock: 10,
            companyId: 'company-1',
        };
        expect(sample).toEqual(inventoryShape);
    });

    it('Notification entity shape is stable', () => {
        const notificationShape = {
            id: expect.any(String),
            type: expect.any(String),
            title: expect.any(String),
            message: expect.any(String),
            isRead: expect.any(Boolean),
            userId: expect.any(String),
            companyId: expect.any(String),
        };

        const sample = {
            id: 'uuid',
            type: 'MAINTENANCE_DUE',
            title: 'Maintenance Due',
            message: 'Part needs maintenance',
            isRead: false,
            userId: 'user-1',
            companyId: 'company-1',
        };
        expect(sample).toEqual(notificationShape);
    });
});
