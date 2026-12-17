import { useEffect, useState, useCallback, useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { motion, AnimatePresence } from 'framer-motion';
import { searchAPI } from '../services/api';
import {
    MagnifyingGlass as Search,
    Users,
    Buildings as Building2,
    ListChecks,
    Package,
    FileText,
    X,
} from '@phosphor-icons/react';
import { useTranslation } from 'react-i18next';
import { useTerminology } from '../hooks/useTerminology';
import { useFacilityStore } from '../store/facilityStore';
import { buildPaletteCommands, type CommandItem } from '../lib/paletteCommands';
import {
    canUseSearchRecord,
    type CapabilityMap,
} from '../config/capabilityRegistry';
import { foldForSearch } from '../lib/format';

// v7.4 A24: CommandItem + buildPaletteCommands moved to lib/paletteCommands
// (own module so test mocks of CommandPalette don't break ShortcutHelpModal).

/** Wait this long after the last keystroke before asking the server (one request per word, not per key). */
export const RECORD_SEARCH_DEBOUNCE_MS = 250;

export default function CommandPalette({ capabilities }: { capabilities?: CapabilityMap }) {
    const [isOpen, setIsOpen] = useState(false);
    const [search, setSearch] = useState('');
    const [selectedIndex, setSelectedIndex] = useState(0);
    const navigate = useNavigate();
    const { t } = useTranslation();
    const terminology = useTerminology();
    const currentSector = useFacilityStore((s) => s.currentFacility?.sector);
    const currentFacilityId = useFacilityStore((s) => s.currentFacilityId);

    // Generate commands based on terminology (single source: buildPaletteCommands)
    const commands = useMemo<CommandItem[]>(
        () => buildPaletteCommands(terminology, t as any, currentSector, capabilities, currentFacilityId),
        [terminology, currentSector, t, capabilities, currentFacilityId]
    );

    // v7.4 A12 — global record search. The query key follows the debounced text, so a slow answer for an
    // older text can never replace the result of the current one (each text is its own cache entry).
    const trimmed = search.trim();
    const [debouncedQuery, setDebouncedQuery] = useState('');
    useEffect(() => {
        const timer = setTimeout(() => setDebouncedQuery(trimmed), RECORD_SEARCH_DEBOUNCE_MS);
        return () => clearTimeout(timer);
    }, [trimmed]);
    const { data: recordData, isFetching: fetching } = useQuery({
        queryKey: ['global-search', debouncedQuery],
        queryFn: ({ signal }) => searchAPI.global(debouncedQuery, signal),
        enabled: isOpen && debouncedQuery.length >= 2,
        staleTime: 15_000,
        placeholderData: (prev) => prev,
    });

    const recordsLoading = fetching || trimmed !== debouncedQuery;

    const recordItems = useMemo<CommandItem[]>(() => {
        if (trimmed.length < 2 || !recordData?.data) return [];
        const r = recordData.data;
        return [
            ...r.workOrders.filter((wo) => canUseSearchRecord('workOrder', capabilities, currentFacilityId, wo.facilityId)).map((wo) => ({
                id: `wo-${wo.id}`,
                label: wo.title,
                sublabel: [wo.status, wo.facility].filter(Boolean).join(' · '),
                icon: ListChecks,
                path: `/work-orders/${wo.id}`,
                section: 'records' as const,
                keywords: [],
            })),
            ...r.facilities.filter(() => canUseSearchRecord('facility', capabilities, currentFacilityId)).map((f) => ({
                id: `fac-${f.id}`,
                label: f.name,
                sublabel: f.sector?.replace(/_/g, ' '),
                icon: Building2,
                path: `/facilities/${f.id}`,
                section: 'records' as const,
                keywords: [],
            })),
            ...r.parts.filter((p) => canUseSearchRecord('part', capabilities, currentFacilityId, p.facilityId)).map((p) => ({
                id: `part-${p.id}`,
                label: p.name,
                sublabel: [p.system, p.facility].filter(Boolean).join(' · '),
                icon: Package,
                path: p.facilityId ? `/facilities/${p.facilityId}` : '/facilities',
                section: 'records' as const,
                keywords: [],
            })),
            ...r.personnel.filter(() => canUseSearchRecord('personnel', capabilities, currentFacilityId)).map((u) => ({
                id: `person-${u.id}`,
                label: u.name,
                sublabel: u.email,
                icon: Users,
                path: '/personnel',
                section: 'records' as const,
                keywords: [],
            })),
        ];
    }, [capabilities, currentFacilityId, recordData, trimmed]);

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

        const query = foldForSearch(search);
        return commands.filter((cmd) => {
            const labelMatch = foldForSearch(cmd.label).includes(query);
            const keywordMatch = cmd.keywords.some((kw) => foldForSearch(kw).includes(query));
            return labelMatch || keywordMatch;
        });
    }, [commands, search]);

    // Group by section
    const navigationItems = filtered.filter((cmd) => cmd.section === 'navigation');
    const quickActionItems = filtered.filter((cmd) => cmd.section === 'quickActions');
    const allFiltered = useMemo(
        () => [...navigationItems, ...quickActionItems, ...recordItems],
        [navigationItems, quickActionItems, recordItems]
    );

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
                <span className="flex-1 min-w-0">
                    <span className="block text-sm font-medium truncate">{cmd.label}</span>
                    {cmd.sublabel && (
                        <span className="block text-[11px] text-n-muted truncate">{cmd.sublabel}</span>
                    )}
                </span>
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
                        className="fixed inset-0 z-[100] bg-[rgb(var(--n-scrim)/0.46)]"
                        onClick={() => setIsOpen(false)}
                    />

                    {/* Modal. Centred by a full-width flex wrapper: motion's scale/y write a transform that would
                        overwrite a -translate-x-1/2 class on the same element. */}
                    <div className="pointer-events-none fixed inset-x-0 top-[20%] z-[101] flex justify-center px-4">
                    <motion.div
                        initial={{ opacity: 0, scale: 0.96, y: -10 }}
                        animate={{ opacity: 1, scale: 1, y: 0 }}
                        exit={{ opacity: 0, scale: 0.96, y: -10 }}
                        transition={{ duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
                        className="pointer-events-auto w-full max-w-lg"
                    >
                        <div className="bg-n-panel rounded-container shadow-elevated border border-n-hairline overflow-hidden">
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
                                    type="button"
                                    onClick={() => setIsOpen(false)}
                                    aria-label={t('common.close')}
                                    className="p-3 -m-1.5 rounded-lg hover:bg-n-panel-alt text-n-muted hover:text-n-text transition-colors"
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

                                        {/* Records Section (v7.4 A12) */}
                                        {trimmed.length >= 2 && (
                                            <div className="space-y-0.5 pt-2 border-t border-n-border/30">
                                                <p className="px-3 py-1.5 text-[10px] font-semibold uppercase tracking-wider text-n-muted/60">
                                                    {t('commandPalette.records', 'Records')}
                                                    {recordsLoading && <span className="ml-2 normal-case font-normal">{t('commandPalette.searching', 'searching…')}</span>}
                                                </p>
                                                {recordItems.length === 0 && !recordsLoading ? (
                                                    <p className="px-3 py-2 text-xs text-n-muted">
                                                        {t('commandPalette.noRecords', 'No matching records')}
                                                    </p>
                                                ) : (
                                                    recordItems.map((cmd) =>
                                                        renderCommandItem(
                                                            cmd,
                                                            allFiltered.findIndex((c) => c.id === cmd.id)
                                                        )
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
                                        <span>{t('commandPalette.navigate', 'navigate')}</span>
                                    </span>
                                    <span className="flex items-center gap-1">
                                        <kbd className="px-1.5 py-0.5 bg-n-panel rounded text-[10px] font-sans border border-n-border">↵</kbd>
                                        <span>{t('commandPalette.select', 'select')}</span>
                                    </span>
                                </div>
                                <span className="flex items-center gap-1">
                                    <kbd className="px-1.5 py-0.5 bg-n-panel rounded text-[10px] font-sans border border-n-border">esc</kbd>
                                    <span>{t('commandPalette.close', 'close')}</span>
                                </span>
                            </div>
                        </div>
                    </motion.div>
                    </div>
                </>
            )}
        </AnimatePresence>
    );
}
