import {
    House as Home,
    Users,
    Buildings as Building2,
    ClipboardText as ClipboardList,
    Plus,
    ListChecks,
    ListPlus,
    Package,
    ShoppingCart,
    Truck,
    BookOpenText as BookOpen,
    GearSix as Settings,
    Wrench,
    TreeStructure,
    Shield,
    Clock,
    ChartBar,
    FileText,
} from '@phosphor-icons/react';
import type { useTerminology } from '../hooks/useTerminology';
import {
    ACTION_ITEMS,
    NAVIGATION_ITEMS,
    canUseActionItem,
    canUseNavigationItem,
    isNavigationItemVisibleForSector,
    type CapabilityMap,
} from '../config/capabilityRegistry';
import { resolveNavigationIdentityLabel } from '../config/routeLabelRegistry';
import type { Sector } from '../store/facilityStore';

export interface CommandItem {
    id: string;
    label: string;
    sublabel?: string;
    icon: React.ComponentType<{ className?: string }>;
    path?: string;
    action?: () => void;
    shortcut?: string;
    section: 'navigation' | 'quickActions' | 'records';
    keywords: string[];
}

interface PalettePresentation {
    id: string;
    label: (term: ReturnType<typeof useTerminology>, t: (key: string, fallbackOrOpts?: any, opts?: any) => string) => string;
    icon: React.ComponentType<{ className?: string }>;
    shortcut?: string;
    keywords: string[];
}

/**
 * Palette membership is intentionally projected from the canonical registry
 * below. This table contains presentation only (labels/icons/shortcuts); it
 * cannot grant access or change a route. A new mobile/route item therefore
 * has one authorization source and one explicit presentation contract.
 */
const NAVIGATION_PRESENTATION: Record<string, PalettePresentation> = {
    dashboard: { id: 'home', label: (term, t) => resolveNavigationIdentityLabel('dashboard', term, t) || term.dashboard, icon: Home, shortcut: 'G D', keywords: ['dashboard', 'home', 'main', 'ana sayfa', 'kontrol paneli'] },
    'work-orders': { id: 'workorders', label: (term, t) => resolveNavigationIdentityLabel('work-orders', term, t) || term.workOrders, icon: ListChecks, shortcut: 'G W', keywords: ['work orders', 'iş emirleri', 'orders', 'emirler', 'tasks'] },
    maintenance: { id: 'maintenance', label: (term, t) => resolveNavigationIdentityLabel('maintenance', term, t) || term.maintenance, icon: ClipboardList, shortcut: 'G M', keywords: ['maintenance', 'bakım', 'records', 'kayıtlar'] },
    fleet: { id: 'fleet', label: (term, t) => resolveNavigationIdentityLabel('fleet', term, t) || term.systems, icon: TreeStructure, shortcut: 'G F', keywords: ['systems', 'sistemler', 'assets', 'hierarchy'] },
    facilities: { id: 'facilities', label: (term, t) => resolveNavigationIdentityLabel('facilities', term, t) || term.facilities, icon: Building2, shortcut: 'G T', keywords: ['facilities', 'tesisler', 'locations', 'places'] },
    inventory: { id: 'inventory', label: (term, t) => resolveNavigationIdentityLabel('inventory', term, t) || term.inventory, icon: Package, shortcut: 'G I', keywords: ['inventory', 'envanter', 'stock', 'parts', 'parçalar'] },
    suppliers: { id: 'suppliers', label: (term, t) => resolveNavigationIdentityLabel('suppliers', term, t) || term.suppliers, icon: Truck, shortcut: 'G S', keywords: ['suppliers', 'tedarikçiler', 'vendors', 'providers'] },
    manuals: { id: 'manuals', label: (term, t) => resolveNavigationIdentityLabel('manuals', term, t) || term.manuals, icon: BookOpen, shortcut: 'G B', keywords: ['manuals', 'el kitapları', 'books', 'guides', 'documents'] },
    personnel: { id: 'personnel', label: (term, t) => resolveNavigationIdentityLabel('personnel', term, t) || term.personnel, icon: Users, shortcut: 'G P', keywords: ['personnel', 'personel', 'staff', 'users', 'employees'] },
    'access-management': { id: 'access-management', label: (term, t) => resolveNavigationIdentityLabel('access-management', term, t), icon: Shield, shortcut: 'G A', keywords: ['access management', 'tenant access', 'roles', 'permissions', 'kullanıcı erişimi'] },
    settings: { id: 'settings', label: (term, t) => resolveNavigationIdentityLabel('settings', term, t) || term.settings, icon: Settings, shortcut: 'G E', keywords: ['settings', 'ayarlar', 'configuration', 'preferences'] },
    'purchase-orders': { id: 'purchase-orders', label: (term, t) => resolveNavigationIdentityLabel('purchase-orders', term, t), icon: ShoppingCart, keywords: ['purchase orders', 'satın alma', 'procurement', 'orders'] },
    'material-requests': { id: 'material-requests', label: (term, t) => resolveNavigationIdentityLabel('material-requests', term, t), icon: ListPlus, keywords: ['material requests', 'malzeme talepleri', 'parts requests'] },
    reports: { id: 'reports', label: (term, t) => resolveNavigationIdentityLabel('reports', term, t), icon: ChartBar, keywords: ['reports', 'raporlar', 'analytics'] },
    checklists: { id: 'checklists', label: (term, t) => resolveNavigationIdentityLabel('checklists', term, t), icon: ClipboardList, keywords: ['checklists', 'kontrol listeleri'] },
    sla: { id: 'sla', label: (term, t) => resolveNavigationIdentityLabel('sla', term, t), icon: Clock, keywords: ['sla', 'service level', 'hedefler'] },
    certificates: { id: 'certificates', label: (term, t) => resolveNavigationIdentityLabel('certificates', term, t) || term.certificates, icon: FileText, keywords: ['certificates', 'sertifikalar', 'compliance'] },
    surveys: { id: 'surveys', label: (term, t) => resolveNavigationIdentityLabel('surveys', term, t), icon: ClipboardList, keywords: ['surveys', 'anketler'] },
    compliance: { id: 'compliance', label: (term, t) => resolveNavigationIdentityLabel('compliance', term, t), icon: Shield, keywords: ['compliance', 'uyumluluk', 'regulatory'] },
};

const ACTION_PRESENTATION: Record<string, PalettePresentation> = {
    'create-workorder': { id: 'create-workorder', label: (_term, t) => t('workOrders.create', 'Create Work Order'), icon: Plus, shortcut: 'C W', keywords: ['create work order', 'new work order', 'iş emri oluştur', 'yeni iş emri', 'add work order'] },
    'create-facility': { id: 'create-facility', label: (term, t) => t('commandPalette.createFacility', 'Create {{facility}}', { facility: term.facility }), icon: Building2, shortcut: 'C F', keywords: ['create facility', 'new facility', 'tesis ekle', 'yeni tesis', 'add facility'] },
    'create-maintenance': { id: 'create-maintenance', label: (term, t) => t('commandPalette.createMaintenance', 'Create {{maintenance}} Record', { maintenance: term.maintenance }), icon: Wrench, shortcut: 'C M', keywords: ['create maintenance', 'new maintenance', 'bakım kaydı oluştur', 'yeni bakım', 'add maintenance'] },
};

/**
 * buildPaletteCommands (v7.4 A24) — single source of truth for the command
 * palette AND the keyboard-shortcut help modal. Lives in its own module so
 * test mocks of CommandPalette don't break consumers.
 */
export function buildPaletteCommands(
    term: ReturnType<typeof useTerminology>,
    t: (key: string, fallbackOrOpts?: any, opts?: any) => string,
    /**
     * `Sector` is the canonical form.  The boolean form remains accepted for
     * older callers/tests and maps `true` to the fleet scope only; production
     * surfaces pass the actual facility sector below.
     */
    sectorOrFleetEnabled: Sector | boolean | undefined,
    capabilities?: CapabilityMap,
    facilityId?: string | null,
): CommandItem[] {
    const sector = typeof sectorOrFleetEnabled === 'string'
        ? sectorOrFleetEnabled
        : sectorOrFleetEnabled === true
            ? 'MARITIME' as const
            : undefined;
    const navigationCommands = NAVIGATION_ITEMS.flatMap((item) => {
        const presentation = NAVIGATION_PRESENTATION[item.id];
        if (!presentation || !isNavigationItemVisibleForSector(item, sector) || !canUseNavigationItem(item, capabilities, facilityId)) {
            return [];
        }
        return [{
            id: presentation.id,
            label: presentation.label(term, t),
            icon: presentation.icon,
            path: item.href,
            shortcut: presentation.shortcut,
            section: 'navigation' as const,
            keywords: presentation.keywords,
        }];
    });
    const actionCommands = ACTION_ITEMS.flatMap((item) => {
        const presentation = ACTION_PRESENTATION[item.id];
        if (!presentation || !canUseActionItem(item, capabilities, facilityId)) return [];
        return [{
            id: presentation.id,
            label: presentation.label(term, t),
            icon: presentation.icon,
            path: item.href,
            shortcut: presentation.shortcut,
            section: 'quickActions' as const,
            keywords: presentation.keywords,
        }];
    });
    return [...navigationCommands, ...actionCommands];
}
