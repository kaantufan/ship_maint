import {
    House as Home,
    Users,
    Buildings as Building2,
    ClipboardText as ClipboardList,
    Plus,
    ListChecks,
    Package,
    Truck,
    BookOpenText as BookOpen,
    GearSix as Settings,
    Wrench,
    Boat as Ship,
} from '@phosphor-icons/react';
import type { useTerminology } from '../hooks/useTerminology';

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

/**
 * buildPaletteCommands (v7.4 A24) — single source of truth for the command
 * palette AND the keyboard-shortcut help modal. Lives in its own module so
 * test mocks of CommandPalette don't break consumers.
 */
export function buildPaletteCommands(
    term: ReturnType<typeof useTerminology>,
    t: (key: string, fallbackOrOpts?: any, opts?: any) => string,
    fleetEnabled: boolean
): CommandItem[] {
    return [
        // Navigation
        { id: 'home', label: term.dashboard, icon: Home, path: '/', shortcut: 'G D', section: 'navigation', keywords: ['dashboard', 'home', 'main', 'ana sayfa', 'kontrol paneli'] },
        { id: 'workorders', label: term.workOrders, icon: ListChecks, path: '/work-orders', shortcut: 'G W', section: 'navigation', keywords: ['work orders', 'iş emirleri', 'orders', 'emirler', 'tasks'] },
        { id: 'maintenance', label: term.maintenance, icon: ClipboardList, path: '/maintenance', shortcut: 'G M', section: 'navigation', keywords: ['maintenance', 'bakım', 'records', 'kayıtlar'] },
        ...(fleetEnabled ? [{ id: 'fleet', label: term.fleet, icon: Ship, path: '/fleet', shortcut: 'G F', section: 'navigation' as const, keywords: ['fleet', 'filo', 'vessels', 'ships', 'gemiler'] }] : []),
        { id: 'facilities', label: term.facilities, icon: Building2, path: '/facilities', shortcut: 'G T', section: 'navigation', keywords: ['facilities', 'tesisler', 'locations', 'places'] },
        { id: 'inventory', label: term.inventory, icon: Package, path: '/inventory', shortcut: 'G I', section: 'navigation', keywords: ['inventory', 'envanter', 'stock', 'parts', 'parçalar'] },
        { id: 'suppliers', label: term.suppliers, icon: Truck, path: '/suppliers', shortcut: 'G S', section: 'navigation', keywords: ['suppliers', 'tedarikçiler', 'vendors', 'providers'] },
        { id: 'manuals', label: term.manuals, icon: BookOpen, path: '/manuals', shortcut: 'G B', section: 'navigation', keywords: ['manuals', 'el kitapları', 'books', 'guides', 'documents'] },
        { id: 'personnel', label: term.personnel, icon: Users, path: '/personnel', shortcut: 'G P', section: 'navigation', keywords: ['personnel', 'personel', 'staff', 'users', 'employees'] },
        { id: 'settings', label: term.settings, icon: Settings, path: '/settings', shortcut: 'G E', section: 'navigation', keywords: ['settings', 'ayarlar', 'configuration', 'preferences'] },
        // Quick Actions
        { id: 'create-workorder', label: t('workOrders.create', 'Create Work Order'), icon: Plus, path: '/work-orders?create=true', shortcut: 'C W', section: 'quickActions', keywords: ['create work order', 'new work order', 'iş emri oluştur', 'yeni iş emri', 'add work order'] },
        { id: 'create-facility', label: t('commandPalette.createFacility', 'Create {{facility}}', { facility: term.facility }), icon: Building2, path: '/facilities?create=true', shortcut: 'C F', section: 'quickActions', keywords: ['create facility', 'new facility', 'tesis ekle', 'yeni tesis', 'add facility'] },
        { id: 'create-maintenance', label: t('commandPalette.createMaintenance', 'Create {{maintenance}} Record', { maintenance: term.maintenance }), icon: Wrench, path: '/maintenance?create=true', shortcut: 'C M', section: 'quickActions', keywords: ['create maintenance', 'new maintenance', 'bakım kaydı oluştur', 'yeni bakım', 'add maintenance'] },
    ];
}
