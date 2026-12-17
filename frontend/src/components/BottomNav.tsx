/**
 * BottomNav — Mobile bottom navigation bar.
 * Shows 5 key items, auto-hides on scroll down, shows on scroll up.
 * Only visible on mobile (< lg breakpoint).
 * Uses safe area padding for notched devices.
 */
import { NavLink, useLocation } from 'react-router-dom';
import { motion, AnimatePresence } from 'framer-motion';
import {
    SquaresFour as LayoutDashboard,
    ListChecks,
    Buildings,
    ClipboardText,
    DotsThree as MoreHorizontal,
    TreeStructure,
    Package,
    Truck,
    BookOpenText,
} from '@phosphor-icons/react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useScrollDirection } from '../hooks/useScrollDirection';
import { useTerminology } from '../hooks/useTerminology';
import { hapticFeedback } from '../utils/pwa';
import { useFacilityStore } from '../store/facilityStore';
import type { Sector } from '../store/facilityStore';
import {
    canUseNavigationItem,
    getMobileNavigationItems,
    isNavigationItemVisibleForSector,
    type CapabilityMap,
    type NavigationItemDef,
} from '../config/capabilityRegistry';
import { resolveNavigationIdentityLabel } from '../config/routeLabelRegistry';

interface NavItem {
    id: string;
    name: string;
    href: string;
    icon: React.ElementType;
}

/** Pure projection used by parity tests and the mobile renderer. */
export function getBottomNavigationDefinitions(
    capabilities: CapabilityMap | undefined,
    facilityId: string | null | undefined,
    sector: Sector | undefined,
) {
    const canShow = (item: NavigationItemDef) => {
        if (!capabilities) return false;
        if (!isNavigationItemVisibleForSector(item, sector)) return false;
        return canUseNavigationItem(item, capabilities, facilityId);
    };
    const project = (item: NavigationItemDef) => ({ id: item.id, href: item.href });
    const bottom = getMobileNavigationItems('primary').filter(canShow).map(project);
    const more = getMobileNavigationItems('more').filter(canShow).map(project);
    return { bottom, more };
}

export function getBottomNavigationLabel(
    navigationItemId: string,
    terminology: ReturnType<typeof useTerminology>,
    translate: (key: string) => string,
): string {
    return resolveNavigationIdentityLabel(navigationItemId, terminology, translate);
}

export default function BottomNav({ capabilities }: { capabilities?: CapabilityMap }) {
    const { t: translate } = useTranslation();
    const scrollDirection = useScrollDirection({ threshold: 15 });
    const location = useLocation();
    const [moreOpen, setMoreOpen] = useState(false);
    const t = useTerminology();
    const currentFacility = useFacilityStore((state) => state.currentFacility);

    const navigationDefinitions = getBottomNavigationDefinitions(
        capabilities,
        currentFacility?.id,
        currentFacility?.sector,
    );
    const presentation: Record<string, { name: string; icon: React.ElementType }> = {
        dashboard: {
            name: getBottomNavigationLabel('dashboard', t, translate) || t.dashboard,
            icon: LayoutDashboard,
        },
        'work-orders': {
            name: getBottomNavigationLabel('work-orders', t, translate) || t.workOrders,
            icon: ListChecks,
        },
        facilities: {
            name: getBottomNavigationLabel('facilities', t, translate) || t.facilities,
            icon: Buildings,
        },
        maintenance: {
            name: getBottomNavigationLabel('maintenance', t, translate) || t.maintenance,
            icon: ClipboardText,
        },
        fleet: {
            name: getBottomNavigationLabel('fleet', t, translate) || t.systems,
            icon: TreeStructure,
        },
        inventory: {
            name: getBottomNavigationLabel('inventory', t, translate) || t.inventory,
            icon: Package,
        },
        suppliers: {
            name: getBottomNavigationLabel('suppliers', t, translate) || t.suppliers,
            icon: Truck,
        },
        manuals: {
            name: getBottomNavigationLabel('manuals', t, translate) || t.manuals,
            icon: BookOpenText,
        },
    };
    const renderItems = (definitions: Array<{ id: string; href: string }>): NavItem[] => (
        definitions.flatMap((definition) => {
            const item = presentation[definition.id];
            return item ? [{ ...definition, ...item }] : [];
        })
    );
    const BOTTOM_NAV_ITEMS = renderItems(navigationDefinitions.bottom);
    const MORE_ITEMS = renderItems(navigationDefinitions.more);

    const isHidden = scrollDirection === 'down';
    const isMoreActive = MORE_ITEMS.some((item) => location.pathname.startsWith(item.href));

    return (
        <>
            {/* More menu popup */}
            <AnimatePresence>
                {moreOpen && (
                    <>
                        {/* Backdrop */}
                        <motion.div
                            className="fixed inset-0 z-40 bg-[rgb(var(--n-scrim)/0.46)] md:hidden"
                            initial={{ opacity: 0 }}
                            animate={{ opacity: 1 }}
                            exit={{ opacity: 0 }}
                            transition={{ duration: 0.2 }}
                            onClick={() => setMoreOpen(false)}
                        />
                        {/* Menu */}
                        <motion.div
                            className="fixed bottom-[calc(4rem+env(safe-area-inset-bottom))] left-4 right-4 z-50 md:hidden
                                       dropdown-glass rounded-container
                                       p-3 grid grid-cols-2 gap-2"
                            initial={{ opacity: 0, y: 20 }}
                            animate={{ opacity: 1, y: 0 }}
                            exit={{ opacity: 0, y: 20 }}
                            transition={{ duration: 0.2, ease: [0.4, 0, 0.2, 1] }}
                        >
                            {MORE_ITEMS.map((item) => {
                                const Icon = item.icon;
                                const isActive = location.pathname === item.href;
                                return (
                                    <NavLink
                                        key={item.href}
                                        to={item.href}
                                        onClick={() => {
                                            hapticFeedback('selection');
                                            setMoreOpen(false);
                                        }}
                                        className={`flex min-h-11 items-center gap-3 px-4 py-3 rounded-control transition-colors duration-200
                                            ${isActive
                                                ? 'bg-n-control text-n-text'
                                                : 'text-n-text-sub hover:bg-n-hover'
                                            }`}
                                    >
                                        <Icon className={`w-5 h-5 ${isActive ? 'text-n-accent' : ''}`} />
                                        <span className="text-sm font-medium">{item.name}</span>
                                    </NavLink>
                                );
                            })}
                        </motion.div>
                    </>
                )}
            </AnimatePresence>

            {/* Bottom Navigation Bar — canvas fill, hairline on top, no shadow */}
            <motion.nav
                aria-label={translate('nav.mobileNavAria')}
                className="fixed bottom-0 left-0 right-0 z-30 md:hidden bottom-nav-glass"
                style={{ paddingBottom: 'env(safe-area-inset-bottom, 0px)' }}
                initial={false}
                animate={{
                    y: isHidden ? 100 : 0,
                }}
                transition={{ duration: 0.2, ease: [0.4, 0, 0.2, 1] }}
            >
                <div className="flex items-center justify-around h-16 px-1">
                    {BOTTOM_NAV_ITEMS.map((item) => {
                        const Icon = item.icon;
                        return (
                            <NavLink
                                key={item.href}
                                to={item.href}
                                end={item.href === '/'}
                                onClick={() => hapticFeedback('tap')}
                                className={({ isActive }) => `
                                    flex flex-col items-center justify-center gap-0.5 flex-1 py-1
                                    rounded-control mx-0.5 transition-all duration-200 min-w-0
                                    ${isActive
                                        ? 'text-n-accent font-semibold'
                                        : 'text-n-muted'
                                    }
                                `}
                            >
                                {({ isActive }) => (
                                    <>
                                        <div className="relative">
                                            <Icon className={`w-5 h-5 transition-transform ${isActive ? 'scale-110' : ''}`} />
                                            {isActive && (
                                                <motion.div
                                                    className="absolute -bottom-1.5 left-1/2 -translate-x-1/2 w-1.5 h-1.5 rounded-full bg-n-accent"
                                                    layoutId="bottomNavIndicator"
                                                    transition={{ duration: 0.2, ease: [0.4, 0, 0.2, 1] }}
                                                />
                                            )}
                                        </div>
                                        <span className={`text-[11px] leading-tight truncate w-full text-center ${isActive ? 'text-n-accent' : ''}`}>
                                            {item.name}
                                        </span>
                                    </>
                                )}
                            </NavLink>
                        );
                    })}

                    {/* More button */}
                    <button
                        aria-label={translate('nav.more')}
                        aria-expanded={moreOpen}
                        onClick={() => {
                            hapticFeedback('tap');
                            setMoreOpen(!moreOpen);
                        }}
                        className={`min-h-11 flex flex-col items-center justify-center gap-0.5 flex-1 py-1
                            rounded-control mx-0.5 transition-all duration-200 min-w-0
                            ${isMoreActive || moreOpen
                                ? 'text-n-accent font-semibold'
                                : 'text-n-muted'
                            }`}
                    >
                        <MoreHorizontal className={`w-5 h-5 transition-transform ${moreOpen ? 'rotate-90 scale-110' : ''}`} />
                        <span className={`text-[11px] leading-tight ${isMoreActive || moreOpen ? 'text-n-accent' : ''}`}>
                            {translate('nav.more')}
                        </span>
                    </button>
                </div>
            </motion.nav>
        </>
    );
}
