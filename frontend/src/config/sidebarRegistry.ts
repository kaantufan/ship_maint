/**
 * V7.1 — Sidebar navigation registry (config-driven, sector-aware)
 *
 * Plan ref: NERYTH_V71_SECTOR_TERMINOLOGY_MATRIX.md §3
 *
 * Her sidebar item'i hangi sektörlerde görünür ve hangi sektörlerde "pinned"
 * (üst sıra) olduğunu burada tanımlar. Layout.tsx bu registry'yi okur.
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
    GearSix as Settings,
} from '@phosphor-icons/react';
import type { Sector } from '../store/facilityStore';
import {
    canManagePersonnel,
    isRoleAtLeast,
    type User,
    type UserRole,
} from '../store/authStore';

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
    /** Görünür olduğu sektörler. 'ALL' = her sektörde göster. */
    visibleFor: Sector[] | 'ALL';
    /** Bu sektörlerde üste alınır (pinned) — sıralamada öne çekilir */
    pinnedFor?: Sector[];
    group: SidebarGroup;
    /** Sektörel gizleme için kullanılır */
    requiresFleet?: boolean;
    /** Route/API contract ile aynı minimum rol. */
    minimumRole?: UserRole;
    /** PersonnelManagerRoute ile aynı dinamik rank yetkisi. */
    requiresPersonnelManagement?: boolean;
    dataTour?: string;
}

const ALL = 'ALL' as const;

// v7.3 B10: exported so CommandPalette can mirror the same sector gating
export const FLEET_SECTORS: Sector[] = ['MARITIME', 'AVIATION', 'TRANSPORTATION'];
const FLEET: Sector[] = FLEET_SECTORS;
const NON_FLEET: Sector[] = [
    'DEFAULT', 'MANUFACTURING', 'FACILITY_MANAGEMENT',
    'ENERGY', 'TELECOMMUNICATIONS', 'AGRICULTURE',
    'CONSTRUCTION', 'WATER_WASTEWATER',
];

export const SIDEBAR_ITEMS: SidebarItemDef[] = [
    // OPERATIONS
    {
        id: 'dashboard',
        href: '/',
        icon: LayoutDashboard,
        labelSource: { type: 'term', key: 'dashboard' },
        visibleFor: ALL,
        group: 'OPERATIONS',
    },
    {
        id: 'work-orders',
        href: '/work-orders',
        icon: ListChecks,
        labelSource: { type: 'term', key: 'workOrders' },
        visibleFor: ALL,
        group: 'OPERATIONS',
    },
    {
        id: 'maintenance',
        href: '/maintenance',
        icon: ClipboardList,
        labelSource: { type: 'term', key: 'maintenance' },
        visibleFor: ALL,
        group: 'OPERATIONS',
    },
    {
        id: 'sla',
        href: '/slas',
        icon: Clock,
        labelSource: { type: 'i18n', key: 'sla.title', fallback: 'SLA' },
        visibleFor: ALL,
        pinnedFor: ['TELECOMMUNICATIONS'],
        group: 'OPERATIONS',
        requiresPersonnelManagement: true,
    },
    {
        id: 'checklists',
        href: '/checklists',
        icon: ClipboardCheck,
        labelSource: { type: 'i18n', key: 'checklists.title', fallback: 'Checklists' },
        visibleFor: ALL,
        group: 'OPERATIONS',
        requiresPersonnelManagement: true,
    },

    // ASSETS — Filo (sadece fleet sektörleri)
    {
        id: 'fleet',
        href: '/fleet',
        icon: Ship,
        labelSource: { type: 'term', key: 'fleet' },
        visibleFor: FLEET,
        pinnedFor: FLEET,
        group: 'ASSETS',
        requiresFleet: true,
    },
    // ASSETS — Tesisler (fleet sektörlerinde gizli, çünkü Filo ana liste)
    {
        id: 'facilities',
        href: '/facilities',
        icon: Building2,
        labelSource: { type: 'term', key: 'facilities' },
        visibleFor: NON_FLEET,
        group: 'ASSETS',
        dataTour: 'facilities-nav',
    },
    {
        id: 'inventory',
        href: '/inventory',
        icon: Package,
        labelSource: { type: 'term', key: 'inventory' },
        visibleFor: ALL,
        group: 'ASSETS',
    },
    {
        id: 'suppliers',
        href: '/suppliers',
        icon: Truck,
        labelSource: { type: 'term', key: 'suppliers' },
        visibleFor: ALL,
        group: 'ASSETS',
    },
    {
        id: 'purchase-orders',
        href: '/purchase-orders',
        icon: ClipboardList,
        labelSource: { type: 'i18n', key: 'purchaseOrders.title', fallback: 'Purchase Orders' },
        visibleFor: ALL,
        group: 'ASSETS',
        minimumRole: 'VIEWER',
    },

    // REFERENCE
    {
        id: 'manuals',
        href: '/manuals',
        icon: BookOpen,
        labelSource: { type: 'term', key: 'manuals' },
        visibleFor: ALL,
        group: 'REFERENCE',
    },
    {
        id: 'certificates',
        href: '/certificates',
        icon: FileText,
        labelSource: { type: 'term', key: 'certificates' },
        // Sertifikalar sadece sertifika ağırlıklı sektörlerde (regülasyon)
        visibleFor: ['MARITIME', 'AVIATION', 'ENERGY', 'WATER_WASTEWATER'],
        pinnedFor: ['MARITIME', 'AVIATION'],
        group: 'REFERENCE',
    },
    {
        id: 'surveys',
        href: '/surveys',
        icon: ClipboardCheck,
        labelSource: { type: 'i18n', key: 'nav.surveys', fallback: 'Surveys' },
        visibleFor: ['MARITIME'],
        pinnedFor: ['MARITIME'],
        group: 'REFERENCE',
    },
    {
        id: 'compliance',
        href: '/compliance',
        icon: FileText,
        labelSource: { type: 'i18n', key: 'compliance.title', fallback: 'Compliance' },
        visibleFor: ['MARITIME', 'AVIATION', 'ENERGY', 'WATER_WASTEWATER'],
        pinnedFor: ['ENERGY', 'WATER_WASTEWATER'],
        group: 'REFERENCE',
    },

    // INSIGHTS
    {
        id: 'reports',
        href: '/reports',
        icon: BarChart3,
        labelSource: { type: 'i18n', key: 'reports.title', fallback: 'Reports' },
        visibleFor: ALL,
        group: 'INSIGHTS',
        minimumRole: 'VIEWER',
    },

    // MANAGEMENT
    {
        id: 'personnel',
        href: '/personnel',
        icon: Users,
        labelSource: { type: 'term', key: 'personnel' },
        visibleFor: ALL,
        group: 'MANAGEMENT',
    },
    {
        id: 'settings',
        href: '/settings',
        icon: Settings,
        labelSource: { type: 'term', key: 'settings' },
        visibleFor: ALL,
        group: 'MANAGEMENT',
    },
];

/**
 * Belirli bir sektör için item set'ini filter + sıralama uygular.
 * Pinned item'lar üste alınır (group içinde).
 */
export function getSidebarItemsForSector(
    sector: Sector | undefined,
    group: SidebarGroup,
    user?: User | null,
): SidebarItemDef[] {
    const items = SIDEBAR_ITEMS.filter((it) => {
        if (it.group !== group) return false;
        // Callers that render user-facing navigation pass the authenticated
        // user. Keeping user optional preserves sector-only inventory tooling.
        if (user !== undefined) {
            if (it.minimumRole && !isRoleAtLeast(user, it.minimumRole)) return false;
            if (it.requiresPersonnelManagement && !canManagePersonnel(user)) return false;
        }
        if (it.visibleFor === 'ALL') return true;
        if (!sector) return it.visibleFor.includes('DEFAULT');
        return it.visibleFor.includes(sector);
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
