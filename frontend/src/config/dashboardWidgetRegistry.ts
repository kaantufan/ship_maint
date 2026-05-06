/**
 * V7.1 — Dashboard widget composition registry
 *
 * Plan ref: NERYTH_V71_SECTOR_TERMINOLOGY_MATRIX.md §5
 *
 * Sektör başına dashboard'a hangi yan widget'ların ekleneceğini tanımlar.
 * Dashboard.tsx ana KPI/calendar/activity widget'ları kendisi render eder;
 * bu registry yalnızca SEKTÖR-ÖZEL ek widget'ları tanımlar.
 */
import { lazy, type LazyExoticComponent } from 'react';
import type { Sector } from '../store/facilityStore';

// Lazy load — ana dashboard bundle'ını şişirmemek için
const OEEDashboard = lazy(() => import('../components/dashboard/widgets/OEEDashboard'));
const CertificatesExpiring = lazy(() => import('../components/dashboard/widgets/CertificatesExpiring'));
const NetworkUptimeBoard = lazy(() => import('../components/dashboard/widgets/NetworkUptimeBoard'));
const SeasonalTaskBoard = lazy(() => import('../components/dashboard/widgets/SeasonalTaskBoard'));
const ProjectMilestones = lazy(() => import('../components/dashboard/widgets/ProjectMilestones'));
const ComplianceStatus = lazy(() => import('../components/dashboard/widgets/ComplianceStatus'));

export interface SectorWidgetDef {
    id: string;
    component: LazyExoticComponent<any>;
    visibleFor: Sector[];
    /** Display order within the sector-specific widgets row (lower = upper-left) */
    order: number;
}

export const SECTOR_WIDGETS: SectorWidgetDef[] = [
    {
        id: 'oee',
        component: OEEDashboard,
        visibleFor: ['MANUFACTURING'],
        order: 1,
    },
    {
        id: 'certs-expiring',
        component: CertificatesExpiring,
        visibleFor: ['MARITIME', 'AVIATION', 'ENERGY', 'WATER_WASTEWATER'],
        order: 2,
    },
    {
        id: 'network-uptime',
        component: NetworkUptimeBoard,
        visibleFor: ['ENERGY', 'TELECOMMUNICATIONS'],
        order: 3,
    },
    {
        id: 'seasonal-tasks',
        component: SeasonalTaskBoard,
        visibleFor: ['AGRICULTURE'],
        order: 4,
    },
    {
        id: 'project-milestones',
        component: ProjectMilestones,
        visibleFor: ['CONSTRUCTION'],
        order: 5,
    },
    {
        id: 'compliance-status',
        component: ComplianceStatus,
        visibleFor: ['MARITIME', 'AVIATION', 'ENERGY', 'WATER_WASTEWATER'],
        order: 6,
    },
];

export function getWidgetsForSector(sector: Sector | undefined): SectorWidgetDef[] {
    if (!sector) return [];
    return SECTOR_WIDGETS
        .filter((w) => w.visibleFor.includes(sector))
        .sort((a, b) => a.order - b.order);
}
