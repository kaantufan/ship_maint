import { useEffect, useState, useMemo } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { X, Keyboard } from '@phosphor-icons/react';
import { useTerminology } from '../hooks/useTerminology';
import { useFacilityStore } from '../store/facilityStore';
import { useCapabilities } from '../hooks/useCapabilities';
import { buildPaletteCommands } from '../lib/paletteCommands';

/**
 * ShortcutHelpModal (v7.4 A24) — opens with "?" anywhere outside inputs.
 * Shortcut list is DERIVED from buildPaletteCommands so it can never drift
 * from the command palette.
 */
export default function ShortcutHelpModal() {
    const [isOpen, setIsOpen] = useState(false);
    const { t } = useTranslation();
    const term = useTerminology();
    const currentSector = useFacilityStore((s) => s.currentFacility?.sector);
    const currentFacilityId = useFacilityStore((s) => s.currentFacilityId);
    const { capabilities } = useCapabilities();

    useEffect(() => {
        const handler = (e: KeyboardEvent) => {
            const target = e.target as HTMLElement | null;
            const inField = !!target && (
                target.tagName === 'INPUT' ||
                target.tagName === 'TEXTAREA' ||
                target.tagName === 'SELECT' ||
                target.isContentEditable
            );
            if (e.key === '?' && !inField && !e.ctrlKey && !e.metaKey && !e.altKey) {
                e.preventDefault();
                setIsOpen((prev) => !prev);
            }
            if (e.key === 'Escape') setIsOpen(false);
        };
        window.addEventListener('keydown', handler);
        return () => window.removeEventListener('keydown', handler);
    }, []);

    const groups = useMemo(() => {
        const commands = buildPaletteCommands(term, t as any, currentSector, capabilities, currentFacilityId).filter((c) => c.shortcut);
        return [
            { title: t('shortcuts.navigation', 'Navigation'), items: commands.filter((c) => c.section === 'navigation').map((c) => ({ label: c.label, keys: c.shortcut! })) },
            { title: t('shortcuts.creation', 'Create'), items: commands.filter((c) => c.section === 'quickActions').map((c) => ({ label: c.label, keys: c.shortcut! })) },
            {
                title: t('shortcuts.general', 'General'),
                items: [
                    { label: t('shortcuts.openPalette', 'Open command palette'), keys: 'Ctrl K' },
                    { label: t('shortcuts.closeDialogs', 'Close dialogs'), keys: 'Esc' },
                    { label: t('shortcuts.showHelp', 'Show this help'), keys: '?' },
                ],
            },
        ];
    }, [term, t, currentSector, capabilities, currentFacilityId]);

    if (!isOpen) return null;

    return createPortal(
        <>
            <div className="fixed inset-0 z-[100] bg-n-bg-0/60 backdrop-blur-sm" onClick={() => setIsOpen(false)} />
            <div
                role="dialog"
                aria-modal="true"
                aria-label={t('shortcuts.title', 'Keyboard Shortcuts')}
                className="fixed top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 z-[101] w-full max-w-2xl mx-4"
            >
                <div className="bg-n-panel rounded-2xl shadow-2xl border border-n-border overflow-hidden">
                    <div className="flex items-center justify-between px-5 py-4 border-b border-n-border/50">
                        <div className="flex items-center gap-2.5">
                            <Keyboard className="w-5 h-5 text-n-accent" />
                            <h2 className="text-base font-semibold text-n-text">{t('shortcuts.title', 'Keyboard Shortcuts')}</h2>
                        </div>
                        <button
                            onClick={() => setIsOpen(false)}
                            aria-label={t('common.close', 'Close')}
                            className="p-2 rounded-lg hover:bg-n-panel-alt text-n-muted hover:text-n-text transition-colors"
                        >
                            <X className="w-4 h-4" />
                        </button>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-6 p-5 max-h-[60vh] overflow-y-auto">
                        {groups.map((group) => (
                            <div key={group.title}>
                                <p className="text-[10px] font-semibold uppercase tracking-wider text-n-muted mb-2.5">{group.title}</p>
                                <ul className="space-y-2">
                                    {group.items.map((item) => (
                                        <li key={`${group.title}-${item.label}`} className="flex items-center justify-between gap-3">
                                            <span className="text-sm text-n-text truncate">{item.label}</span>
                                            <span className="flex items-center gap-1 flex-shrink-0">
                                                {item.keys.split(' ').map((k, i) => (
                                                    <kbd key={i} className="px-1.5 py-0.5 bg-n-panel-alt rounded text-[10px] font-sans border border-n-border text-n-muted">
                                                        {k}
                                                    </kbd>
                                                ))}
                                            </span>
                                        </li>
                                    ))}
                                </ul>
                            </div>
                        ))}
                    </div>
                </div>
            </div>
        </>,
        document.body
    );
}
