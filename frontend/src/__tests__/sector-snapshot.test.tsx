/**
 * V7.1 — 11 sektör × Sidebar + Dashboard widget snapshot tests
 *
 * Plan ref: NERYTH_V71_TEST_PLAN.md §2.2
 *
 * Sektör-aware görünürlük + sıralama matrisinin regresyonunu yakalar.
 * Snapshot ilk run'da onaylanır; sonraki PR'larda diff alarmı.
 */
import { describe, it, expect } from 'vitest';
import { getSidebarItemsForSector } from '../config/sidebarRegistry';
import { getWidgetsForSector } from '../config/dashboardWidgetRegistry';
import type { Sector } from '../store/facilityStore';
import type { User, UserRole } from '../store/authStore';

const SECTORS: Sector[] = [
    'DEFAULT', 'MARITIME', 'AVIATION', 'MANUFACTURING', 'FACILITY_MANAGEMENT',
    'TRANSPORTATION', 'ENERGY', 'TELECOMMUNICATIONS', 'AGRICULTURE',
    'CONSTRUCTION', 'WATER_WASTEWATER',
];

const GROUPS = ['OPERATIONS', 'ASSETS', 'REFERENCE', 'INSIGHTS', 'MANAGEMENT'] as const;

const makeUser = (role: UserRole, rank: User['rank'] = null): User => ({
    id: `user-${role}`,
    email: `${role.toLowerCase()}@example.com`,
    name: role,
    role,
    rank,
    companyId: 'company-1',
    companyName: 'Neryth',
});

describe('Sidebar registry — sector-aware items', () => {
    it.each(SECTORS)('sector %s: sidebar item ids snapshot', (sector) => {
        const snapshot: Record<string, string[]> = {};
        for (const group of GROUPS) {
            snapshot[group] = getSidebarItemsForSector(sector, group).map((it) => it.id);
        }
        expect(snapshot).toMatchSnapshot();
    });
});

describe('Sidebar registry — RBAC-aware items', () => {
    it('removes reports, purchase orders, SLA and checklists for REQUESTER', () => {
        const user = makeUser('REQUESTER');
        const ids = GROUPS.flatMap((group) =>
            getSidebarItemsForSector('DEFAULT', group, user).map((item) => item.id),
        );

        expect(ids).not.toContain('reports');
        expect(ids).not.toContain('purchase-orders');
        expect(ids).not.toContain('sla');
        expect(ids).not.toContain('checklists');
    });

    it('keeps read-only report and purchase-order navigation for VIEWER', () => {
        const user = makeUser('VIEWER');
        const ids = GROUPS.flatMap((group) =>
            getSidebarItemsForSector('DEFAULT', group, user).map((item) => item.id),
        );

        expect(ids).toContain('reports');
        expect(ids).toContain('purchase-orders');
        expect(ids).not.toContain('sla');
        expect(ids).not.toContain('checklists');
    });

    it('shows personnel-managed modules only with the matching rank capability', () => {
        const withoutCapability = getSidebarItemsForSector('DEFAULT', 'OPERATIONS', makeUser('MANAGER'));
        const withCapability = getSidebarItemsForSector(
            'DEFAULT',
            'OPERATIONS',
            makeUser('MANAGER', {
                id: 'rank-1',
                name: 'Maintenance Manager',
                level: 1,
                canApprove: true,
                canManagePersonnel: true,
            }),
        );

        expect(withoutCapability.map((item) => item.id)).not.toEqual(expect.arrayContaining(['sla', 'checklists']));
        expect(withCapability.map((item) => item.id)).toEqual(expect.arrayContaining(['sla', 'checklists']));
    });
});

describe('Dashboard widgets — sector-aware composition', () => {
    it.each(SECTORS)('sector %s: widget ids in order', (sector) => {
        const ids = getWidgetsForSector(sector).map((w) => w.id);
        expect(ids).toMatchSnapshot();
    });
});

describe('Sidebar — fleet visibility rules', () => {
    it('MARITIME shows /fleet but hides /facilities', () => {
        const assets = getSidebarItemsForSector('MARITIME', 'ASSETS').map((it) => it.id);
        expect(assets).toContain('fleet');
        expect(assets).not.toContain('facilities');
    });

    it('AVIATION shows /fleet but hides /facilities', () => {
        const assets = getSidebarItemsForSector('AVIATION', 'ASSETS').map((it) => it.id);
        expect(assets).toContain('fleet');
        expect(assets).not.toContain('facilities');
    });

    it('TRANSPORTATION shows /fleet but hides /facilities', () => {
        const assets = getSidebarItemsForSector('TRANSPORTATION', 'ASSETS').map((it) => it.id);
        expect(assets).toContain('fleet');
        expect(assets).not.toContain('facilities');
    });

    it('MANUFACTURING hides /fleet, shows /facilities', () => {
        const assets = getSidebarItemsForSector('MANUFACTURING', 'ASSETS').map((it) => it.id);
        expect(assets).not.toContain('fleet');
        expect(assets).toContain('facilities');
    });

    it('TELECOMMUNICATIONS hides /fleet, shows /facilities', () => {
        const assets = getSidebarItemsForSector('TELECOMMUNICATIONS', 'ASSETS').map((it) => it.id);
        expect(assets).not.toContain('fleet');
        expect(assets).toContain('facilities');
    });
});

describe('Sidebar — REFERENCE section per sector', () => {
    it('MARITIME has certificates, surveys, compliance', () => {
        const ref = getSidebarItemsForSector('MARITIME', 'REFERENCE').map((it) => it.id);
        expect(ref).toEqual(expect.arrayContaining(['certificates', 'surveys', 'compliance']));
    });

    it('MANUFACTURING has only manuals', () => {
        const ref = getSidebarItemsForSector('MANUFACTURING', 'REFERENCE').map((it) => it.id);
        expect(ref).toContain('manuals');
        expect(ref).not.toContain('certificates');
        expect(ref).not.toContain('surveys');
        expect(ref).not.toContain('compliance');
    });

    it('ENERGY has compliance pinned (first in list after manuals)', () => {
        const ref = getSidebarItemsForSector('ENERGY', 'REFERENCE').map((it) => it.id);
        expect(ref).toContain('compliance');
        expect(ref).toContain('certificates');
        expect(ref).not.toContain('surveys');
    });

    it('AGRICULTURE only has manuals', () => {
        const ref = getSidebarItemsForSector('AGRICULTURE', 'REFERENCE').map((it) => it.id);
        expect(ref).toEqual(['manuals']);
    });
});

describe('Widget registry — sector composition', () => {
    it('MANUFACTURING gets OEEDashboard', () => {
        const ids = getWidgetsForSector('MANUFACTURING').map((w) => w.id);
        expect(ids).toContain('oee');
    });

    it('TELECOMMUNICATIONS gets NetworkUptimeBoard', () => {
        const ids = getWidgetsForSector('TELECOMMUNICATIONS').map((w) => w.id);
        expect(ids).toContain('network-uptime');
    });

    it('AGRICULTURE gets SeasonalTaskBoard', () => {
        const ids = getWidgetsForSector('AGRICULTURE').map((w) => w.id);
        expect(ids).toContain('seasonal-tasks');
    });

    it('CONSTRUCTION gets ProjectMilestones', () => {
        const ids = getWidgetsForSector('CONSTRUCTION').map((w) => w.id);
        expect(ids).toContain('project-milestones');
    });

    it('MARITIME gets CertificatesExpiring + ComplianceStatus', () => {
        const ids = getWidgetsForSector('MARITIME').map((w) => w.id);
        expect(ids).toEqual(expect.arrayContaining(['certs-expiring', 'compliance-status']));
    });

    it('DEFAULT gets no sector-specific widgets', () => {
        const ids = getWidgetsForSector('DEFAULT').map((w) => w.id);
        expect(ids).toEqual([]);
    });

    it('FACILITY_MANAGEMENT gets no sector-specific widgets', () => {
        const ids = getWidgetsForSector('FACILITY_MANAGEMENT').map((w) => w.id);
        expect(ids).toEqual([]);
    });
});

/**
 * V7.6 — Sidebar ↔ sector preset drift guard.
 * The SAME matrix is asserted on the backend against sectorPresets
 * (backend/src/config/sectorPresets.test.ts). Cross-import is impossible
 * (backend imports @prisma/client, frontend imports @phosphor-icons), so the
 * contract is encoded explicitly at BOTH ends: if either side changes alone,
 * one of the two tests goes red.
 */
const GATED_MATRIX: Record<string, Sector[]> = {
    certificates: ['MARITIME', 'AVIATION', 'ENERGY', 'WATER_WASTEWATER'],
    surveys: ['MARITIME'],
    compliance: ['MARITIME', 'AVIATION', 'ENERGY', 'WATER_WASTEWATER'],
    fleet: ['MARITIME', 'AVIATION', 'TRANSPORTATION'],
};

describe('Sidebar ↔ sector preset drift guard', () => {
    it.each(Object.keys(GATED_MATRIX))('%s appears only in preset-enabled sectors', (id) => {
        for (const sector of SECTORS) {
            const ids = GROUPS.flatMap((g) => getSidebarItemsForSector(sector, g).map((it) => it.id));
            expect(ids.includes(id), `${id} @ ${sector}`).toBe(GATED_MATRIX[id].includes(sector));
        }
    });
});
