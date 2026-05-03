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
    Boat as Ship,
    Package,
    Truck,
    BookOpenText,
} from '@phosphor-icons/react';
import { useState } from 'react';
import { useScrollDirection } from '../hooks/useScrollDirection';
import { useTerminology } from '../hooks/useTerminology';
import { hapticFeedback } from '../utils/pwa';

interface NavItem {
    name: string;
    href: string;
    icon: React.ElementType;
}

export default function BottomNav() {
    const scrollDirection = useScrollDirection({ threshold: 15 });
    const location = useLocation();
    const [moreOpen, setMoreOpen] = useState(false);
    const t = useTerminology();

    const BOTTOM_NAV_ITEMS: NavItem[] = [
        { name: t.dashboard, href: '/', icon: LayoutDashboard },
        { name: t.workOrders, href: '/work-orders', icon: ListChecks },
        { name: t.facilities, href: '/my-facilities', icon: Buildings },
        { name: t.maintenance, href: '/maintenance', icon: ClipboardText },
    ];

    const MORE_ITEMS: NavItem[] = [
        { name: t.fleet, href: '/fleet', icon: Ship },
        { name: t.inventory, href: '/inventory', icon: Package },
        { name: t.suppliers, href: '/suppliers', icon: Truck },
        { name: t.manuals, href: '/manuals', icon: BookOpenText },
    ];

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
                            className="fixed inset-0 bg-black/50 z-40 md:hidden"
                            initial={{ opacity: 0 }}
                            animate={{ opacity: 1 }}
                            exit={{ opacity: 0 }}
                            transition={{ duration: 0.2 }}
                            onClick={() => setMoreOpen(false)}
                        />
                        {/* Menu */}
                        <motion.div
                            className="fixed bottom-[calc(4rem+env(safe-area-inset-bottom))] left-4 right-4 z-50 md:hidden
                                       dropdown-glass rounded-xl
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
                                        className={`flex items-center gap-3 px-4 py-3 rounded-lg transition-colors duration-200
                                            ${isActive
                                                ? 'bg-n-accent/10 text-n-accent-light'
                                                : 'text-n-text-sub hover:bg-n-panel-alt'
                                            }`}
                                    >
                                        <Icon className="w-5 h-5" />
                                        <span className="text-sm font-medium">{item.name}</span>
                                    </NavLink>
                                );
                            })}
                        </motion.div>
                    </>
                )}
            </AnimatePresence>

            {/* Bottom Navigation Bar — Glass */}
            <motion.nav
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
                                    rounded-lg mx-0.5 transition-all duration-200 min-w-0
                                    ${isActive
                                        ? 'text-n-accent-light'
                                        : 'text-n-muted/60'
                                    }
                                `}
                            >
                                {({ isActive }) => (
                                    <>
                                        <div className="relative">
                                            <Icon className={`w-5 h-5 transition-transform ${isActive ? 'scale-110' : ''}`} />
                                            {isActive && (
                                                <motion.div
                                                    className="absolute -bottom-1.5 left-1/2 -translate-x-1/2 w-1.5 h-1.5 rounded-full"
                                                    style={{
                                                        background: 'var(--n-accent)',
                                                        boxShadow: '0 0 6px rgba(6, 182, 212, 0.6)',
                                                    }}
                                                    layoutId="bottomNavIndicator"
                                                    transition={{ duration: 0.2, ease: [0.4, 0, 0.2, 1] }}
                                                />
                                            )}
                                        </div>
                                        <span className={`text-[10px] leading-tight font-medium truncate w-full text-center
                                            ${isActive ? 'text-n-accent-light' : ''}`}>
                                            {item.name}
                                        </span>
                                    </>
                                )}
                            </NavLink>
                        );
                    })}

                    {/* More button */}
                    <button
                        onClick={() => {
                            hapticFeedback('tap');
                            setMoreOpen(!moreOpen);
                        }}
                        className={`flex flex-col items-center justify-center gap-0.5 flex-1 py-1
                            rounded-lg mx-0.5 transition-all duration-200 min-w-0
                            ${isMoreActive || moreOpen
                                ? 'text-n-accent-light'
                                : 'text-n-muted/60'
                            }`}
                    >
                        <MoreHorizontal className={`w-5 h-5 transition-transform ${moreOpen ? 'rotate-90 scale-110' : ''}`} />
                        <span className={`text-[10px] leading-tight font-medium
                            ${isMoreActive || moreOpen ? 'text-n-accent-light' : ''}`}>
                            More
                        </span>
                    </button>
                </div>
            </motion.nav>
        </>
    );
}
