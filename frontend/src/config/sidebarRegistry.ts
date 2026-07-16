/**
 * V7.1 — Sidebar navigation registry (config-driven, sector-aware)
 *
 * Plan ref: NERYTH_V71_SECTOR_TERMINOLOGY_MATRIX.md §3
 *
 * Sidebar presentation lives here; route capabilities and sector visibility
 * are projected from capabilityRegistry so desktop cannot drift from mobile
 * or the command palette.
 */

import {
    SquaresFour as LayoutDashboard,
    ListChecks,
    ClipboardText as ClipboardList,
    Clock,
    Notepad as ClipboardCheck,
    BookOpenText as BookOpen,
    FileText,
    Buildings as Building2,
    Boat as Ship,
    Package,
    Truck,
    ChartBar as BarChart3,
    Users,
    Shield,
    GearSix as Settings,
} from '@phosphor-icons/react';
import type { Sector } from '../store/facilityStore';
import {
    type User,
    type UserRole,
} from '../store/authStore';
import {
    hasCapability,
    isNavigationItemVisibleForSector,
    projectNavigationItem,
    type CapabilityKey,
    type CapabilityMap,
    type NavigationItemDef,
} from './capabilityRegistry';

// Kept as a compatibility export for presentation consumers.  The scope is
// owned by capabilityRegistry; no sidebar/mobile/palette copy may diverge.
export { FLEET_SECTORS } from './capabilityRegistry';

export type SidebarGroup =
    | 'OPERATIONS'      // Ana operasyon: Panel, İş Emirleri, Bakım, SLA, Kontrol Listeleri
    | 'ASSETS'          // Varlıklar: Filo/Tesisler, Envanter, Tedarikçiler, Satın Alma
    | 'REFERENCE'       // Referans: Sertifikalar, Anketler, Uyumluluk
    | 'INSIGHTS'        // Analiz: Raporlar
    | 'MANAGEMENT';     // Yönetim: Personel, Ayarlar

export interface SidebarItemDef {
    id: string;
    href: string;
    icon: any;
    /** "facilities" gibi useTerminology key'i, ya da i18n path "sla.title" */
    labelSource:
        | { type: 'term'; key: 'dashboard' | 'workOrders' | 'maintenance' | 'fleet' | 'facilities' | 'inventory' | 'suppliers' | 'manuals' | 'certificates' | 'personnel' | 'settings' }
        | { type: 'i18n'; key: string; fallback: string };
    /** Bu sektörlerde üste alınır (pinned) — sıralamada öne çekilir */
    pinnedFor?: Sector[];
    group: SidebarGroup;
    /** Route/API contract ile aynı minimum rol. */
    minimumRole?: UserRole;
    /** Server-authoritative capability contract used by every navigation surface. */
    capability: CapabilityKey;
    /** Projected canonical sector gate; never authored in sidebar metadata. */
    sectorScope?: NavigationItemDef['sectorScope'];
    /** Facility context required before the item may be shown. */
    facilityContext: 'none' | 'optional' | 'required';
    /** PersonnelManagerRoute ile aynı dinamik rank yetkisi. */
    requiresPersonnelManagement?: boolean;
    /** Canonical tenant account administration; never inherited by ranks/SUPER_ADMIN. */
    requiresTenantAdmin?: boolean;
    /** Facility-scoped opt-in module; hidden unless explicitly enabled. */
    requiresSlaModule?: boolean;
    dataTour?: string;
}

/**
 * Presentation metadata intentionally omits route/security fields. Those
 * fields are projected from capabilityRegistry below so a sidebar item cannot
 * silently drift from the mobile, palette, or direct-route contract.
 */
type SidebarItemPresentationDef = Omit<SidebarItemDef, 'href' | 'capability' | 'facilityContext' | 'sectorScope'> & {
    id: string;
};

const SIDEBAR_ITEM_METADATA: SidebarItemPresentationDef[] = [
    // OPERATIONS
    {
        id: 'dashboard',
        icon: LayoutDashboard,
        labelSource: { type: 'term', key: 'dashboard' },
        group: 'OPERATIONS',
    },
    {
        id: 'work-orders',
        icon: ListChecks,
        labelSource: { type: 'term', key: 'workOrders' },
        group: 'OPERATIONS',
    },
    {
        id: 'maintenance',
        icon: ClipboardList,
        labelSource: { type: 'term', key: 'maintenance' },
        group: 'OPERATIONS',
    },
    {
        id: 'sla',
        icon: Clock,
        labelSource: { type: 'i18n', key: 'sla.title', fallback: 'SLA' },
        pinnedFor: ['TELECOMMUNICATIONS'],
        group: 'OPERATIONS',
        requiresSlaModule: true,
    },
    {
        id: 'checklists',
        icon: ClipboardCheck,
        labelSource: { type: 'i18n', key: 'checklists.title', fallback: 'Checklists' },
        group: 'OPERATIONS',
        requiresPersonnelManagement: true,
    },

    // ASSETS — Filo (sadece fleet sektörleri)
    {
        id: 'fleet',
        icon: Ship,
        labelSource: { type: 'term', key: 'fleet' },
        pinnedFor: ['MARITIME', 'AVIATION', 'TRANSPORTATION'],
        group: 'ASSETS',
    },
    // ASSETS — Tesisler.  Facilities is a tenant-level entry point and is
    // intentionally available in every sector; the canonical registry owns
    // any future sector gate.
    {
        id: 'facilities',
        icon: Building2,
        labelSource: { type: 'term', key: 'facilities' },
        group: 'ASSETS',
        dataTour: 'facilities-nav',
    },
    {
        id: 'inventory',
        icon: Package,
        labelSource: { type: 'term', key: 'inventory' },
        group: 'ASSETS',
    },
    {
        id: 'suppliers',
        icon: Truck,
        labelSource: { type: 'term', key: 'suppliers' },
        group: 'ASSETS',
    },
    {
        id: 'purchase-orders',
        icon: ClipboardList,
        labelSource: { type: 'i18n', key: 'purchaseOrders.title', fallback: 'Purchase Orders' },
        group: 'ASSETS',
        minimumRole: 'VIEWER',
    },
    {
        id: 'material-requests',
        icon: Package,
        labelSource: { type: 'i18n', key: 'purchaseOrders.materialRequests', fallback: 'Material Requests' },
        group: 'ASSETS',
    },

    // REFERENCE
    {
        id: 'manuals',
        icon: BookOpen,
        labelSource: { type: 'term', key: 'manuals' },
        group: 'REFERENCE',
    },
    {
        id: 'certificates',
        icon: FileText,
        labelSource: { type: 'term', key: 'certificates' },
        pinnedFor: ['MARITIME', 'AVIATION'],
        group: 'REFERENCE',
    },
    {
        id: 'surveys',
        icon: ClipboardCheck,
        labelSource: { type: 'i18n', key: 'nav.surveys', fallback: 'Surveys' },
        pinnedFor: ['MARITIME'],
        group: 'REFERENCE',
    },
    {
        id: 'compliance',
        icon: FileText,
        labelSource: { type: 'i18n', key: 'compliance.title', fallback: 'Compliance' },
        pinnedFor: ['ENERGY', 'WATER_WASTEWATER'],
        group: 'REFERENCE',
    },

    // INSIGHTS
    {
        id: 'reports',
        icon: BarChart3,
        labelSource: { type: 'i18n', key: 'reports.title', fallback: 'Reports' },
        group: 'INSIGHTS',
        minimumRole: 'VIEWER',
    },

    // MANAGEMENT
    {
        id: 'personnel',
        icon: Users,
        labelSource: { type: 'term', key: 'personnel' },
        group: 'MANAGEMENT',
    },
    {
        id: 'access-management',
        icon: Shield,
        labelSource: { type: 'i18n', key: 'accessManagement.title', fallback: 'Access Management' },
        group: 'MANAGEMENT',
        requiresTenantAdmin: true,
    },
    {
        id: 'settings',
        icon: Settings,
        labelSource: { type: 'term', key: 'settings' },
        group: 'MANAGEMENT',
    },
];

/**
 * Explicit projection layer: sidebar metadata owns presentation and sector
 * grouping, while route/security fields come from capabilityRegistry. This
 * makes a href or capability drift fail at module load instead of silently
 * creating a second authorization contract.
 */
export const SIDEBAR_ITEMS: SidebarItemDef[] = SIDEBAR_ITEM_METADATA.map((item) => (
    projectNavigationItem(item)
));

/**
 * Structural/sector-only view used by registry snapshot tests and design
 * tooling. Production navigation must use getSidebarItemsForSector with an
 * actor capability snapshot; an omitted snapshot intentionally yields no
 * user-facing items.
 */
export function getSidebarDefinitionsForSector(
    sector: Sector | undefined,
    group: SidebarGroup,
): SidebarItemDef[] {
    const items = SIDEBAR_ITEMS.filter((it) => {
        if (it.group !== group) return false;
        return isNavigationItemVisibleForSector(it, sector);
    });
    const pinned: SidebarItemDef[] = [];
    const rest: SidebarItemDef[] = [];
    for (const it of items) {
        if (sector && it.pinnedFor?.includes(sector)) pinned.push(it);
        else rest.push(it);
    }
    return [...pinned, ...rest];
}

/**
 * Belirli bir sektör için item set'ini filter + sıralama uygular.
 * Pinned item'lar üste alınır (group içinde).
 */
export function getSidebarItemsForSector(
    sector: Sector | undefined,
    group: SidebarGroup,
    _user: User | null | undefined,
    modules?: { slaEnabled?: boolean; facilityId?: string | null; capabilities: CapabilityMap },
): SidebarItemDef[] {
    if (!modules?.capabilities) return [];
    const items = SIDEBAR_ITEMS.filter((it) => {
        if (it.group !== group) return false;
        if (!hasCapability(modules.capabilities, it.capability)) return false;
        if (it.facilityContext === 'required' && !modules.facilityId) {
            return false;
        }
        if (it.requiresSlaModule && modules.slaEnabled !== true) return false;
        return isNavigationItemVisibleForSector(it, sector);
    });

    // Pinned'ları üste al
    const pinned: SidebarItemDef[] = [];
    const rest: SidebarItemDef[] = [];
    for (const it of items) {
        if (sector && it.pinnedFor?.includes(sector)) pinned.push(it);
        else rest.push(it);
    }
    return [...pinned, ...rest];
}
