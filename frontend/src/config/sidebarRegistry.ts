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
    TreeStructure,
    ListPlus,
    Package,
    ShoppingCart,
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
    CAPABILITY_KEYS,
    hasCapability,
    isModuleHidden,
    isNavigationItemVisibleForSector,
    projectNavigationItem,
    type CapabilityKey,
    type CapabilityMap,
    type NavigationItemDef,
} from './capabilityRegistry';
import {
    getNavigationLabelSource,
    type StaticPageLabelSource,
} from './routeLabelRegistry';

export type SidebarGroup =
    | 'OPERATIONS'      // Ana operasyon: Panel, İş Emirleri, Bakım, SLA, Kontrol Listeleri
    | 'ASSETS'          // Varlıklar: seçili tesis sistemleri, Envanter, Tedarikçiler, Satın Alma
    | 'REFERENCE'       // Referans: Sertifikalar, Anketler, Uyumluluk
    | 'INSIGHTS'        // Analiz: Raporlar
    | 'MANAGEMENT';     // Yönetim: tesis portföyü, Personel, Ayarlar

export interface SidebarItemDef {
    id: string;
    href: string;
    icon: any;
    /** "facilities" gibi useTerminology key'i, ya da i18n path "sla.title" */
    labelSource: StaticPageLabelSource;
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
    /** Not listed for an actor who holds this capability (the route stays open). */
    hiddenWhenCapability?: CapabilityKey;
    dataTour?: string;
}

/**
 * Presentation metadata intentionally omits route/security fields. Those
 * fields are projected from capabilityRegistry below so a sidebar item cannot
 * silently drift from the mobile, palette, or direct-route contract.
 */
type SidebarItemPresentationDef = Omit<SidebarItemDef, 'href' | 'capability' | 'facilityContext' | 'sectorScope' | 'labelSource'> & {
    id: string;
};

const SIDEBAR_ITEM_METADATA: SidebarItemPresentationDef[] = [
    // OPERATIONS
    {
        id: 'dashboard',
        icon: LayoutDashboard,
        group: 'OPERATIONS',
    },
    {
        id: 'work-orders',
        icon: ListChecks,
        group: 'OPERATIONS',
    },
    {
        id: 'maintenance',
        icon: ClipboardList,
        group: 'OPERATIONS',
    },
    {
        id: 'sla',
        icon: Clock,
        pinnedFor: ['TELECOMMUNICATIONS'],
        group: 'OPERATIONS',
        requiresSlaModule: true,
    },
    {
        id: 'checklists',
        icon: ClipboardCheck,
        group: 'OPERATIONS',
        requiresPersonnelManagement: true,
    },

    // ASSETS — selected-facility System -> Part hierarchy.
    {
        id: 'fleet',
        icon: TreeStructure,
        group: 'ASSETS',
    },
    {
        id: 'inventory',
        icon: Package,
        group: 'ASSETS',
    },
    {
        id: 'suppliers',
        icon: Truck,
        group: 'ASSETS',
    },
    {
        id: 'purchase-orders',
        icon: ShoppingCart,
        group: 'ASSETS',
        minimumRole: 'VIEWER',
    },
    {
        id: 'material-requests',
        icon: ListPlus,
        group: 'ASSETS',
    },

    // REFERENCE
    {
        id: 'manuals',
        icon: BookOpen,
        group: 'REFERENCE',
    },
    {
        id: 'certificates',
        icon: FileText,
        pinnedFor: ['MARITIME', 'AVIATION'],
        group: 'REFERENCE',
    },
    {
        id: 'surveys',
        icon: ClipboardCheck,
        pinnedFor: ['MARITIME'],
        group: 'REFERENCE',
    },
    {
        id: 'compliance',
        icon: FileText,
        pinnedFor: ['ENERGY', 'WATER_WASTEWATER'],
        group: 'REFERENCE',
    },

    // INSIGHTS
    {
        id: 'reports',
        icon: BarChart3,
        group: 'INSIGHTS',
        minimumRole: 'VIEWER',
    },

    // MANAGEMENT
    // Facilities is the tenant-wide portfolio entry point. Its canonical
    // route remains universally available; only its presentation group moves.
    {
        id: 'facilities',
        icon: Building2,
        group: 'MANAGEMENT',
        dataTour: 'facilities-nav',
    },
    {
        id: 'personnel',
        icon: Users,
        group: 'MANAGEMENT',
        // One menu entry for people: a tenant admin starts at Access
        // Management, whose header links to Personnel (duties, devices).
        hiddenWhenCapability: CAPABILITY_KEYS.TENANT_ACCESS_MANAGE,
    },
    {
        id: 'access-management',
        icon: Shield,
        group: 'MANAGEMENT',
        requiresTenantAdmin: true,
    },
    {
        id: 'settings',
        icon: Settings,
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
    projectNavigationItem({
        ...item,
        labelSource: getNavigationLabelSource(item.id),
    })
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
        if (isModuleHidden(it.id)) return false;
        if (!hasCapability(modules.capabilities, it.capability)) return false;
        if (it.hiddenWhenCapability && hasCapability(modules.capabilities, it.hiddenWhenCapability)) return false;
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
