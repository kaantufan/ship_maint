import { UserRole } from '@prisma/client';
import { describe, expect, it, vi } from 'vitest';
import {
    DOCUMENT_FACILITY_INCLUDE,
    FacilityScopeError,
    assertDocumentFacilityAccess,
    assertEntityFacilityAccess,
    facilityScopeFingerprint,
    getAccessibleFacilityIds,
    resolveCertificateParent,
    resolveDocumentFacilityScope,
    resolveMaintenanceParent,
    resolveWorkOrderParent,
} from '../facilityScopeService';

const buildUser = (role: UserRole = UserRole.TECHNICIAN) => ({
    id: 'user-1',
    companyId: 'company-1',
    role,
});

describe('facilityScopeService', () => {
    describe('document facility scope', () => {
        it('uses one canonical include for every supported document parent', () => {
            expect(DOCUMENT_FACILITY_INCLUDE).toMatchObject({
                system: expect.any(Object),
                part: expect.any(Object),
                maintenanceRecord: expect.any(Object),
                workOrder: expect.any(Object),
                certificate: expect.any(Object),
            });
        });

        it.each([
            [{ facilityId: 'facility-1' }, 'facility-1'],
            [{ systemId: 'system-1', system: { facilityId: 'facility-1' } }, 'facility-1'],
            [{ partId: 'part-1', part: { system: { facilityId: 'facility-1' } } }, 'facility-1'],
            [{
                maintenanceRecordId: 'maintenance-1',
                maintenanceRecord: { part: { system: { facilityId: 'facility-1' } } },
            }, 'facility-1'],
            [{ workOrderId: 'wo-1', workOrder: { facilityId: 'facility-1' } }, 'facility-1'],
            [{ certificateId: 'cert-1', certificate: { facilityId: 'facility-1' } }, 'facility-1'],
        ])('resolves a linked document to its effective facility', (document, facilityId) => {
            expect(resolveDocumentFacilityScope(document)).toEqual({
                kind: 'facility',
                facilityId,
            });
        });

        it('distinguishes a truly organization-wide document from an unresolved link', () => {
            expect(resolveDocumentFacilityScope({ facilityId: null })).toEqual({
                kind: 'organization-wide',
                facilityId: null,
            });
            expect(resolveDocumentFacilityScope({
                facilityId: null,
                systemId: 'missing-system',
                system: null,
            })).toEqual({
                kind: 'invalid',
                facilityId: null,
            });
        });

        it('never treats a certificate document as organization-wide', () => {
            expect(resolveDocumentFacilityScope({
                certificateId: 'cert-missing',
                certificate: null,
            })).toEqual({ kind: 'invalid', facilityId: null });
            expect(resolveDocumentFacilityScope({
                certificateId: 'cert-1',
                certificate: { facilityId: 'facility-1' },
                facilityId: 'facility-2',
            })).toEqual({ kind: 'invalid', facilityId: null });
        });

        it('fails closed when linked parents resolve to conflicting facilities', () => {
            expect(resolveDocumentFacilityScope({
                facilityId: 'facility-1',
                systemId: 'system-2',
                system: { facilityId: 'facility-2' },
            })).toEqual({ kind: 'invalid', facilityId: null });
        });

        it('authorizes through active assignments and rejects an unresolved linked document', async () => {
            const findMany = vi.fn().mockResolvedValue([{ facilityId: 'facility-1' }]);
            const db = { facilityAssignment: { findMany } } as any;
            const user = buildUser(UserRole.TECHNICIAN);

            await expect(assertDocumentFacilityAccess(db, user, {
                workOrderId: 'wo-1',
                workOrder: { facilityId: 'facility-1' },
            })).resolves.toBe('facility-1');
            await expect(assertDocumentFacilityAccess(db, user, {
                workOrderId: 'wo-missing',
                workOrder: null,
            })).rejects.toMatchObject({
                status: 403,
                code: 'DOCUMENT_SCOPE_INVALID',
            });
            expect(findMany).toHaveBeenCalledWith({
                where: {
                    userId: 'user-1',
                    facility: { deletedAt: null, isActive: true },
                },
                select: { facilityId: true },
            });
        });
    });

    describe('facilityScopeFingerprint', () => {
        it('is stable regardless of assignment query order and changes after revocation', () => {
            expect(facilityScopeFingerprint(['facility-b', 'facility-a'])).toBe(
                facilityScopeFingerprint(['facility-a', 'facility-b'])
            );
            expect(facilityScopeFingerprint(['facility-a'])).not.toBe(
                facilityScopeFingerprint(['facility-a', 'facility-b'])
            );
            expect(facilityScopeFingerprint(null)).toBe('tenant-wide');
        });
    });

    describe('getAccessibleFacilityIds', () => {
        it.each([UserRole.ADMIN, UserRole.SUPER_ADMIN])(
            'returns tenant-wide scope for %s without querying assignments',
            async (role) => {
                const findMany = vi.fn();
                const db = { facilityAssignment: { findMany } } as any;

                await expect(getAccessibleFacilityIds(db, buildUser(role))).resolves.toBeNull();
                expect(findMany).not.toHaveBeenCalled();
            }
        );

        it.each([
            UserRole.MANAGER,
            UserRole.TECHNICIAN,
            UserRole.VIEWER,
            UserRole.REQUESTER,
        ])('returns unique, active facility assignments for %s', async (role) => {
            const findMany = vi.fn().mockResolvedValue([
                { facilityId: 'facility-1' },
                { facilityId: 'facility-1' },
                { facilityId: 'facility-2' },
            ]);
            const db = { facilityAssignment: { findMany } } as any;

            await expect(getAccessibleFacilityIds(db, buildUser(role))).resolves.toEqual([
                'facility-1',
                'facility-2',
            ]);
            expect(findMany).toHaveBeenCalledWith({
                where: {
                    userId: 'user-1',
                    facility: { deletedAt: null, isActive: true },
                },
                select: { facilityId: true },
            });
        });
    });

    describe('assertEntityFacilityAccess', () => {
        it('allows an assigned facility and rejects an unassigned facility with a typed error', async () => {
            const db = {
                facilityAssignment: {
                    findMany: vi.fn().mockResolvedValue([{ facilityId: 'facility-1' }]),
                },
            } as any;
            const user = buildUser(UserRole.VIEWER);

            await expect(assertEntityFacilityAccess(db, user, 'facility-1')).resolves.toBeUndefined();
            await expect(assertEntityFacilityAccess(db, user, 'facility-2')).rejects.toMatchObject({
                status: 403,
                code: 'FACILITY_ACCESS_DENIED',
            });
        });

        it('denies a missing facility for non-admin users', async () => {
            const db = {
                facilityAssignment: { findMany: vi.fn().mockResolvedValue([]) },
            } as any;

            await expect(assertEntityFacilityAccess(db, buildUser(), null)).rejects.toBeInstanceOf(
                FacilityScopeError
            );
        });

        it('verifies an admin facility still belongs to the active tenant scope', async () => {
            const findFirst = vi.fn().mockResolvedValueOnce({ id: 'facility-1' }).mockResolvedValueOnce(null);
            const db = {
                facility: { findFirst },
                facilityAssignment: { findMany: vi.fn() },
            } as any;
            const admin = buildUser(UserRole.ADMIN);

            await expect(assertEntityFacilityAccess(db, admin, 'facility-1')).resolves.toBeUndefined();
            await expect(assertEntityFacilityAccess(db, admin, 'foreign-facility')).rejects.toMatchObject({
                status: 403,
                code: 'FACILITY_ACCESS_DENIED',
            });
            expect(findFirst).toHaveBeenNthCalledWith(1, {
                where: { id: 'facility-1', deletedAt: null, isActive: true },
                select: { id: true },
            });
        });
    });

    describe('resolveMaintenanceParent', () => {
        it('loads the parent with facility scope inside the database predicate', async () => {
            const findFirst = vi.fn().mockResolvedValue({
                id: 'maintenance-1',
                status: 'PENDING',
                performedById: 'user-1',
                part: { system: { facilityId: 'facility-1' } },
            });
            const db = {
                facilityAssignment: {
                    findMany: vi.fn().mockResolvedValue([{ facilityId: 'facility-1' }]),
                },
                maintenanceRecord: { findFirst },
            } as any;

            await expect(
                resolveMaintenanceParent(db, buildUser(), 'maintenance-1', 'read')
            ).resolves.toMatchObject({ id: 'maintenance-1', facilityId: 'facility-1' });
            expect(findFirst).toHaveBeenCalledWith({
                where: {
                    id: 'maintenance-1',
                    part: {
                        deletedAt: null,
                        system: {
                            deletedAt: null,
                            facility: {
                                id: { in: ['facility-1'] },
                                deletedAt: null,
                                isActive: true,
                            },
                        },
                    },
                },
                select: {
                    id: true,
                    status: true,
                    performedById: true,
                    part: { select: { system: { select: { facilityId: true } } } },
                },
            });
        });

        it('hides an unassigned or foreign-tenant parent as not found', async () => {
            const db = {
                facilityAssignment: {
                    findMany: vi.fn().mockResolvedValue([{ facilityId: 'facility-1' }]),
                },
                maintenanceRecord: { findFirst: vi.fn().mockResolvedValue(null) },
            } as any;

            await expect(
                resolveMaintenanceParent(db, buildUser(), 'foreign-maintenance', 'write')
            ).rejects.toMatchObject({
                status: 404,
                code: 'MAINTENANCE_NOT_FOUND',
            });
        });
    });

    describe('resolveWorkOrderParent', () => {
        it('binds the work order to a non-deleted active assigned facility', async () => {
            const findFirst = vi.fn().mockResolvedValue({
                id: 'wo-1',
                assignedToId: 'user-1',
                facilityId: 'facility-1',
            });
            const db = {
                facilityAssignment: {
                    findMany: vi.fn().mockResolvedValue([{ facilityId: 'facility-1' }]),
                },
                workOrder: { findFirst },
            } as any;

            await expect(resolveWorkOrderParent(db, buildUser(), 'wo-1')).resolves.toEqual({
                id: 'wo-1',
                assignedToId: 'user-1',
                facilityId: 'facility-1',
            });
            expect(findFirst).toHaveBeenCalledWith({
                where: {
                    id: 'wo-1',
                    deletedAt: null,
                    facility: {
                        id: { in: ['facility-1'] },
                        deletedAt: null,
                        isActive: true,
                    },
                },
                select: { id: true, assignedToId: true, facilityId: true },
            });
        });

        it('fails closed when the work order facility cannot resolve', async () => {
            const db = {
                facilityAssignment: { findMany: vi.fn().mockResolvedValue([]) },
                workOrder: {
                    findFirst: vi.fn().mockResolvedValue({
                        id: 'wo-orphan',
                        assignedToId: 'user-1',
                        facilityId: null,
                    }),
                },
            } as any;

            await expect(resolveWorkOrderParent(db, buildUser(), 'wo-orphan')).rejects.toMatchObject({
                status: 404,
                code: 'WORK_ORDER_NOT_FOUND',
            });
        });
    });

    describe('resolveCertificateParent', () => {
        const dbWith = (certificate: unknown, assigned: string[] = []) => ({
            facilityAssignment: { findMany: vi.fn().mockResolvedValue(assigned.map((facilityId) => ({ facilityId }))) },
            facility: { findFirst: vi.fn().mockResolvedValue({ id: 'facility-1' }) },
            certificate: { findFirst: vi.fn().mockResolvedValue(certificate) },
        }) as unknown as Parameters<typeof resolveCertificateParent>[0];

        it('returns the certificate facility to an assigned user', async () => {
            const db = dbWith({ id: 'cert-1', facilityId: 'facility-1' }, ['facility-1']);

            await expect(resolveCertificateParent(db, buildUser(), 'cert-1')).resolves.toEqual({
                id: 'cert-1',
                facilityId: 'facility-1',
                immutable: false,
            });
            expect(db.certificate.findFirst).toHaveBeenCalledWith({
                where: { id: 'cert-1' },
                select: {
                    id: true,
                    facilityId: true,
                    status: true,
                    renewedCertificate: { select: { id: true } },
                },
            });
        });

        it('lets a tenant admin through when the facility is active', async () => {
            const db = dbWith({ id: 'cert-1', facilityId: 'facility-1' });

            await expect(resolveCertificateParent(db, buildUser(UserRole.ADMIN), 'cert-1')).resolves.toMatchObject({
                facilityId: 'facility-1',
            });
        });

        it.each([
            [{ status: 'RENEWED', renewedCertificate: null }],
            [{ status: 'ACTIVE', renewedCertificate: { id: 'cert-2' } }],
        ])('flags renewed history as immutable %j', async (state) => {
            const db = dbWith({ id: 'cert-1', facilityId: 'facility-1', ...state }, ['facility-1']);

            await expect(resolveCertificateParent(db, buildUser(), 'cert-1')).resolves.toMatchObject({
                immutable: true,
            });
        });

        it('answers 404 for an unknown or cross-tenant certificate', async () => {
            await expect(resolveCertificateParent(dbWith(null), buildUser(), 'cert-x')).rejects.toMatchObject({
                status: 404,
                code: 'CERTIFICATE_NOT_FOUND',
            });
        });

        it('answers 403 when the actor is not assigned to the certificate facility', async () => {
            const db = dbWith({ id: 'cert-1', facilityId: 'facility-1' }, ['facility-other']);

            await expect(resolveCertificateParent(db, buildUser(), 'cert-1')).rejects.toMatchObject({
                status: 403,
                code: 'FACILITY_ACCESS_DENIED',
            });
        });
    });
});
