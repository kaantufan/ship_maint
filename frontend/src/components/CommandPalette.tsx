import { useEffect, useState, useCallback, useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import { motion, AnimatePresence } from 'framer-motion';
import {
    MagnifyingGlass as Search,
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
    FileText,
    Wrench,
    Boat as Ship,
    X,
} from '@phosphor-icons/react';
import { useTranslation } from 'react-i18next';
import { useTerminology } from '../hooks/useTerminology';
import { useFacilityStore } from '../store/facilityStore';
import { FLEET_SECTORS } from '../config/sidebarRegistry';

interface CommandItem {
    id: string;
    label: string;
    icon: React.ComponentType<{ className?: string }>;
    path?: string;
    action?: () => void;
    shortcut?: string;
    section: 'navigation' | 'quickActions';
    keywords: string[];
}

export default function CommandPalette() {
    const [isOpen, setIsOpen] = useState(false);
    const [search, setSearch] = useState('');
    const [selectedIndex, setSelectedIndex] = useState(0);
    const navigate = useNavigate();
    const { t } = useTranslation();
    const terminology = useTerminology();
    // v7.3 B10: the palette used to offer Fleet navigation in every sector,
    // bypassing the sidebar's sector gating (visibleFor: FLEET). Mirror it here.
    const currentSector = useFacilityStore((s) => s.currentFacility?.sector);
    const fleetEnabled = !!currentSector && (FLEET_SECTORS as readonly string[]).includes(currentSector);

    // Generate commands based on terminology
    const commands = useMemo<CommandItem[]>(() => {
        const term = terminology;

        return [
            // Navigation
            {
                id: 'home',
                label: term.dashboard,
                icon: Home,
                path: '/',
                shortcut: 'G D',
                section: 'navigation',
                keywords: ['dashboard', 'home', 'main', 'ana sayfa', 'kontrol paneli'],
            },
            {
                id: 'workorders',
                label: term.workOrders,
                icon: ListChecks,
                path: '/work-orders',
                shortcut: 'G W',
                section: 'navigation',
                keywords: ['work orders', 'iş emirleri', 'orders', 'emirler', 'tasks'],
            },
            {
                id: 'maintenance',
                label: term.maintenance,
                icon: ClipboardList,
                path: '/maintenance',
                shortcut: 'G M',
                section: 'navigation',
                keywords: ['maintenance', 'bakım', 'records', 'kayıtlar'],
            },
            // Fleet entry only for fleet sectors (MARITIME/AVIATION/TRANSPORTATION) — see B10 note above
            ...(fleetEnabled ? [{
                id: 'fleet',
                label: term.fleet,
                icon: Ship,
                path: '/fleet',
                shortcut: 'G F',
                section: 'navigation' as const,
                keywords: ['fleet', 'filo', 'vessels', 'ships', 'gemiler'],
            }] : []),
            {
                id: 'facilities',
                label: term.facilities,
                icon: Building2,
                path: '/facilities',
                shortcut: 'G T',
                section: 'navigation',
                keywords: ['facilities', 'tesisler', 'locations', 'places'],
            },
            {
                id: 'inventory',
                label: term.inventory,
                icon: Package,
                path: '/inventory',
                shortcut: 'G I',
                section: 'navigation',
                keywords: ['inventory', 'envanter', 'stock', 'parts', 'parçalar'],
            },
            {
                id: 'suppliers',
                label: term.suppliers,
                icon: Truck,
                path: '/suppliers',
                shortcut: 'G S',
                section: 'navigation',
                keywords: ['suppliers', 'tedarikçiler', 'vendors', 'providers'],
            },
            {
                id: 'manuals',
                label: term.manuals,
                icon: BookOpen,
                path: '/manuals',
                shortcut: 'G B',
                section: 'navigation',
                keywords: ['manuals', 'el kitapları', 'books', 'guides', 'documents'],
            },
            {
                id: 'personnel',
                label: term.personnel,
                icon: Users,
                path: '/personnel',
                shortcut: 'G P',
                section: 'navigation',
                keywords: ['personnel', 'personel', 'staff', 'users', 'employees'],
            },
            {
                id: 'settings',
                label: term.settings,
                icon: Settings,
                path: '/settings',
                shortcut: 'G E',
                section: 'navigation',
                keywords: ['settings', 'ayarlar', 'configuration', 'preferences'],
            },
            // Quick Actions
            {
                id: 'create-workorder',
                label: t('workOrders.create', 'Create Work Order'),
                icon: Plus,
                path: '/work-orders?create=true',
                shortcut: 'C W',
                section: 'quickActions',
                keywords: [
                    'create work order',
                    'new work order',
                    'iş emri oluştur',
                    'yeni iş emri',
                    'add work order',
                ],
            },
            {
                id: 'create-facility',
                label: t("commandPalette.createFacility", "Create {{facility}}", { facility: term.facility }),
                icon: Building2,
                path: '/facilities?create=true',
                shortcut: 'C F',
                section: 'quickActions',
                keywords: [
                    'create facility',
                    'new facility',
                    'tesis ekle',
                    'yeni tesis',
                    'add facility',
                ],
            },
            {
                id: 'create-maintenance',
                label: t("commandPalette.createMaintenance", "Create {{maintenance}} Record", { maintenance: term.maintenance }),
                icon: Wrench,
                path: '/maintenance?create=true',
                shortcut: 'C M',
                section: 'quickActions',
                keywords: [
                    'create maintenance',
                    'new maintenance',
                    'bakım kaydı oluştur',
                    'yeni bakım',
                    'add maintenance',
                ],
            },
        ];
    }, [terminology, fleetEnabled, t]);

    // Listen for Ctrl+K or Cmd+K
    useEffect(() => {
        const handleKeyDown = (e: KeyboardEvent) => {
            if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
                e.preventDefault();
                setIsOpen((prev) => !prev);
            }
            if (e.key === 'Escape') {
                setIsOpen(false);
            }
        };
        window.addEventListener('keydown', handleKeyDown);
        return () => window.removeEventListener('keydown', handleKeyDown);
    }, []);

    // Reset state when opening
    useEffect(() => {
        if (isOpen) {
            setSearch('');
            setSelectedIndex(0);
        }
    }, [isOpen]);

    // Fuzzy search filtering
    const filtered = useMemo(() => {
        if (!search.trim()) return commands;

        const query = search.toLowerCase();
        return commands.filter((cmd) => {
            const labelMatch = cmd.label.toLowerCase().includes(query);
            const keywordMatch = cmd.keywords.some((kw) => kw.toLowerCase().includes(query));
            return labelMatch || keywordMatch;
        });
    }, [commands, search]);

    // Group by section
    const navigationItems = filtered.filter((cmd) => cmd.section === 'navigation');
    const quickActionItems = filtered.filter((cmd) => cmd.section === 'quickActions');
    const allFiltered = [...navigationItems, ...quickActionItems];

    // Handle selection
    const handleSelect = useCallback(
        (cmd: CommandItem) => {
            if (cmd.path) {
                navigate(cmd.path);
            }
            if (cmd.action) {
                cmd.action();
            }
            setIsOpen(false);
            setSearch('');
        },
        [navigate]
    );

    // Keyboard navigation
    useEffect(() => {
        if (!isOpen) return;

        const handleKeyDown = (e: KeyboardEvent) => {
            if (e.key === 'ArrowDown') {
                e.preventDefault();
                setSelectedIndex((i) => Math.min(i + 1, allFiltered.length - 1));
            } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                setSelectedIndex((i) => Math.max(i - 1, 0));
            } else if (e.key === 'Enter') {
                e.preventDefault();
                if (allFiltered[selectedIndex]) {
                    handleSelect(allFiltered[selectedIndex]);
                }
            }
        };

        window.addEventListener('keydown', handleKeyDown);
        return () => window.removeEventListener('keydown', handleKeyDown);
    }, [isOpen, allFiltered, selectedIndex, handleSelect]);

    // Update selected index when filtered results change
    useEffect(() => {
        setSelectedIndex(0);
    }, [search]);

    const renderCommandItem = (cmd: CommandItem, index: number) => {
        const isSelected = allFiltered[index]?.id === cmd.id && allFiltered.findIndex((c) => c.id === cmd.id) === selectedIndex;
        const globalIndex = allFiltered.findIndex((c) => c.id === cmd.id);

        return (
            <button
                key={cmd.id}
                onClick={() => handleSelect(cmd)}
                onMouseEnter={() => setSelectedIndex(globalIndex)}
                className={`
                    w-full flex items-center gap-3 px-3 py-2.5 rounded-xl text-left transition-all duration-150
                    ${isSelected ? 'bg-n-accent/20 text-n-accent' : 'hover:bg-n-panel-alt text-n-text'}
                `}
            >
                <cmd.icon
                    className={`w-4 h-4 flex-shrink-0 ${isSelected ? 'text-n-accent' : 'text-n-muted'}`}
                />
                <span className="flex-1 text-sm font-medium truncate">{cmd.label}</span>
                {cmd.shortcut && (
                    <span className={`text-xs px-1.5 py-0.5 rounded ${isSelected ? 'bg-n-accent/20' : 'bg-n-panel-alt'}`}>
                        {cmd.shortcut}
                    </span>
                )}
            </button>
        );
    };

    return (
        <AnimatePresence>
            {isOpen && (
                <>
                    {/* Backdrop */}
                    <motion.div
                        initial={{ opacity: 0 }}
                        animate={{ opacity: 1 }}
                        exit={{ opacity: 0 }}
                        transition={{ duration: 0.15 }}
                        className="fixed inset-0 z-[100] bg-n-bg-0/60 backdrop-blur-sm"
                        onClick={() => setIsOpen(false)}
                    />

                    {/* Modal */}
                    <motion.div
                        initial={{ opacity: 0, scale: 0.96, y: -10 }}
                        animate={{ opacity: 1, scale: 1, y: 0 }}
                        exit={{ opacity: 0, scale: 0.96, y: -10 }}
                        transition={{ duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
                        className="fixed top-[20%] left-1/2 -translate-x-1/2 z-[101] w-full max-w-lg mx-4"
                    >
                        <div className="bg-n-panel/95 dark:bg-n-panel/98 backdrop-blur-xl rounded-2xl shadow-2xl border border-n-border overflow-hidden">
                            {/* Search Header */}
                            <div className="flex items-center gap-3 px-4 py-3.5 border-b border-n-border/50">
                                <Search className="w-5 h-5 text-n-muted flex-shrink-0" />
                                <input
                                    type="text"
                                    value={search}
                                    onChange={(e) => setSearch(e.target.value)}
                                    placeholder={t('commandPalette.placeholder', 'Search commands...')}
                                    className="flex-1 bg-transparent text-n-text placeholder:text-n-muted outline-none text-base"
                                    autoFocus
                                />
                                <button
                                    onClick={() => setIsOpen(false)}
                                    className="p-1.5 rounded-lg hover:bg-n-panel-alt text-n-muted hover:text-n-text transition-colors"
                                >
                                    <X className="w-4 h-4" />
                                </button>
                            </div>

                            {/* Results */}
                            <div className="max-h-[60vh] overflow-y-auto p-2 space-y-1">
                                {allFiltered.length === 0 ? (
                                    <div className="py-8 text-center text-n-muted">
                                        <FileText className="w-10 h-10 mx-auto mb-3 opacity-40" />
                                        <p>{t('commandPalette.noResults', 'No results found')}</p>
                                    </div>
                                ) : (
                                    <>
                                        {/* Navigation Section */}
                                        {navigationItems.length > 0 && (
                                            <div className="space-y-0.5">
                                                <p className="px-3 py-1.5 text-[10px] font-semibold uppercase tracking-wider text-n-muted/60">
                                                    {t('commandPalette.navigation', 'Navigation')}
                                                </p>
                                                {navigationItems.map((cmd) =>
                                                    renderCommandItem(
                                                        cmd,
                                                        allFiltered.findIndex((c) => c.id === cmd.id)
                                                    )
                                                )}
                                            </div>
                                        )}

                                        {/* Quick Actions Section */}
                                        {quickActionItems.length > 0 && (
                                            <div className="space-y-0.5 pt-2 border-t border-n-border/30">
                                                <p className="px-3 py-1.5 text-[10px] font-semibold uppercase tracking-wider text-n-muted/60">
                                                    {t('commandPalette.quickActions', 'Quick Actions')}
                                                </p>
                                                {quickActionItems.map((cmd) =>
                                                    renderCommandItem(
                                                        cmd,
                                                        allFiltered.findIndex((c) => c.id === cmd.id)
                                                    )
                                                )}
                                            </div>
                                        )}
                                    </>
                                )}
                            </div>

                            {/* Footer */}
                            <div className="flex items-center justify-between px-4 py-2.5 bg-n-panel-alt/50 border-t border-n-border/30 text-[11px] text-n-muted">
                                <div className="flex items-center gap-4">
                                    <span className="flex items-center gap-1">
                                        <kbd className="px-1.5 py-0.5 bg-n-panel rounded text-[10px] font-sans border border-n-border">↑↓</kbd>
                                        <span>navigate</span>
                                    </span>
                                    <span className="flex items-center gap-1">
                                        <kbd className="px-1.5 py-0.5 bg-n-panel rounded text-[10px] font-sans border border-n-border">↵</kbd>
                                        <span>select</span>
                                    </span>
                                </div>
                                <span className="flex items-center gap-1">
                                    <kbd className="px-1.5 py-0.5 bg-n-panel rounded text-[10px] font-sans border border-n-border">esc</kbd>
                                    <span>close</span>
                                </span>
                            </div>
                        </div>
                    </motion.div>
                </>
            )}
        </AnimatePresence>
    );
}
