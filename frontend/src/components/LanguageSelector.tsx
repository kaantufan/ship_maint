import { useState, useRef, useEffect, useId, startTransition } from 'react';
import { useTranslation } from 'react-i18next';
import { CaretDown as ChevronDown, Globe } from '@phosphor-icons/react';

// S0-T6: native language names (UX best practice — kullanıcı kendi dilini kendi alfabesinde tanır)
// V7.6: all 11 parity-checked locale bundles are selectable; Arabic direction is
// applied centrally by the i18n languageChanged handler.
const LANGUAGES = [
    { code: 'en', name: 'English', flag: 'GB' },
    { code: 'tr', name: 'Türkçe', flag: 'TR' },
    { code: 'es', name: 'Español', flag: 'ES' },
    { code: 'zh', name: '中文', flag: 'CN' },
    { code: 'de', name: 'Deutsch', flag: 'DE' },
    { code: 'ru', name: 'Русский', flag: 'RU' },
    { code: 'fr', name: 'Français', flag: 'FR' },
    { code: 'ja', name: '日本語', flag: 'JP' },
    { code: 'ko', name: '한국어', flag: 'KR' },
    { code: 'pt', name: 'Português', flag: 'BR' },
    { code: 'ar', name: 'العربية', flag: 'SA' },
];

// Simple flag emoji from country code
function getFlagEmoji(countryCode: string): string {
    const codePoints = countryCode
        .toUpperCase()
        .split('')
        .map((char) => 127397 + char.charCodeAt(0));
    return String.fromCodePoint(...codePoints);
}

interface LanguageSelectorProps {
    variant?: 'default' | 'compact';
    className?: string;
}

export default function LanguageSelector({ variant = 'default', className = '' }: LanguageSelectorProps) {
    const { i18n } = useTranslation();
    const [isOpen, setIsOpen] = useState(false);
    const ref = useRef<HTMLDivElement>(null);
    const triggerRef = useRef<HTMLButtonElement>(null);
    const menuId = useId();

    const currentLang = LANGUAGES.find((l) => l.code === i18n.language) || LANGUAGES[0];

    useEffect(() => {
        const handler = (e: MouseEvent) => {
            if (ref.current && !ref.current.contains(e.target as Node)) {
                setIsOpen(false);
            }
        };
        document.addEventListener('mousedown', handler);
        return () => document.removeEventListener('mousedown', handler);
    }, []);

    useEffect(() => {
        if (!isOpen) return undefined;
        const handleEscape = (event: KeyboardEvent) => {
            if (event.key !== 'Escape') return;
            event.preventDefault();
            setIsOpen(false);
            triggerRef.current?.focus();
        };
        document.addEventListener('keydown', handleEscape);
        return () => document.removeEventListener('keydown', handleEscape);
    }, [isOpen]);

    const handleSelect = (code: string) => {
        setIsOpen(false);
        // v7.4 A2: language change re-renders the whole tree at once; mark it as
        // a transition so the click stays responsive instead of freezing the UI.
        startTransition(() => {
            i18n.changeLanguage(code);
        });
        globalThis.queueMicrotask(() => triggerRef.current?.focus());
    };

    if (variant === 'compact') {
        return (
            <div className={`relative ${className}`} ref={ref}>
                <button
                    ref={triggerRef}
                    type="button"
                    onClick={() => setIsOpen(!isOpen)}
                    aria-label={currentLang.name}
                    aria-expanded={isOpen}
                    aria-haspopup="menu"
                    aria-controls={isOpen ? menuId : undefined}
                    className="flex items-center gap-1.5 p-2 rounded-btn text-n-muted hover:text-n-text hover:bg-n-panel-alt/50 transition-all duration-200"
                    title={currentLang.name}
                >
                    <Globe size={16} />
                    <span className="text-xs font-medium">{currentLang.code.toUpperCase()}</span>
                </button>
                {isOpen && (
                    <div id={menuId} className="absolute end-0 top-full mt-1 w-48 rounded-lg overflow-hidden shadow-dropdown dropdown-glass z-50" role="menu">
                        <div className="p-1.5 max-h-[320px] overflow-y-auto">
                            {LANGUAGES.map((lang) => (
                                <button
                                    key={lang.code}
                                    type="button"
                                    role="menuitemradio"
                                    aria-checked={lang.code === i18n.language}
                                    onClick={() => handleSelect(lang.code)}
                                    className={`w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-sm transition-colors duration-180 ${
                                        lang.code === i18n.language
                                            ? 'bg-n-accent/10 text-n-accent font-medium'
                                            : 'text-n-text-sub hover:bg-n-panel-alt/70 hover:text-n-text'
                                    }`}
                                >
                                    <span className="text-base">{getFlagEmoji(lang.flag)}</span>
                                    <span>{lang.name}</span>
                                </button>
                            ))}
                        </div>
                    </div>
                )}
            </div>
        );
    }

    return (
        <div className={`relative ${className}`} ref={ref}>
            <button
                ref={triggerRef}
                type="button"
                onClick={() => setIsOpen(!isOpen)}
                aria-expanded={isOpen}
                aria-haspopup="menu"
                aria-controls={isOpen ? menuId : undefined}
                className="flex items-center gap-2 px-3 py-2 rounded-btn border border-n-border bg-n-panel hover:bg-n-panel-alt transition-all duration-200 min-w-[180px]"
            >
                <span className="text-base">{getFlagEmoji(currentLang.flag)}</span>
                <span className="text-sm font-medium text-n-text flex-1 text-start">{currentLang.name}</span>
                <ChevronDown size={14} className={`text-n-muted transition-transform duration-200 ${isOpen ? 'rotate-180' : ''}`} />
            </button>
            {isOpen && (
                <div id={menuId} className="absolute start-0 top-full mt-1 w-full rounded-lg overflow-hidden shadow-dropdown dropdown-glass z-50" role="menu">
                    <div className="p-1.5 max-h-[320px] overflow-y-auto">
                        {LANGUAGES.map((lang) => (
                            <button
                                key={lang.code}
                                type="button"
                                role="menuitemradio"
                                aria-checked={lang.code === i18n.language}
                                onClick={() => handleSelect(lang.code)}
                                className={`w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-sm transition-colors duration-180 ${
                                    lang.code === i18n.language
                                        ? 'bg-n-accent/10 text-n-accent font-medium'
                                        : 'text-n-text-sub hover:bg-n-panel-alt/70 hover:text-n-text'
                                }`}
                            >
                                <span className="text-base">{getFlagEmoji(lang.flag)}</span>
                                <span>{lang.name}</span>
                            </button>
                        ))}
                    </div>
                </div>
            )}
        </div>
    );
}
