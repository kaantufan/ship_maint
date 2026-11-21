import { useState, useRef, useEffect, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { motion, AnimatePresence } from 'framer-motion';
import { CaretDown as ChevronDown, MagnifyingGlass as Search, X, Anchor } from '@phosphor-icons/react';
import { countries, type Country } from '../data/countries';
import { foldForSearch } from '../lib/format';

interface CountrySelectProps {
    value: string;
    onChange: (value: string) => void;
    placeholder?: string;
    disabled?: boolean;
    className?: string;
}

export default function CountrySelect({
    value,
    onChange,
    placeholder,
    disabled = false,
    className = '',
}: CountrySelectProps) {
    const { t } = useTranslation();
    const effectivePlaceholder = placeholder ?? t('facilities.selectCountry');
    const [isOpen, setIsOpen] = useState(false);
    const [search, setSearch] = useState('');
    const containerRef = useRef<HTMLDivElement>(null);
    const searchInputRef = useRef<HTMLInputElement>(null);

    const selectedCountry = useMemo(() => {
        if (!value) return null;
        return countries.find(
            c => c.name === value || c.code === value
        ) || null;
    }, [value]);

    const filtered = useMemo(() => {
        if (!search.trim()) return countries;
        const q = foldForSearch(search).trim();
        return countries.filter(
            c => foldForSearch(c.name).includes(q) || foldForSearch(c.code).includes(q)
        );
    }, [search]);

    // Group into maritime and other
    const maritimeCountries = filtered.filter(c => c.maritime);
    const otherCountries = filtered.filter(c => !c.maritime);

    useEffect(() => {
        if (isOpen && searchInputRef.current) {
            searchInputRef.current.focus();
        }
    }, [isOpen]);

    useEffect(() => {
        const handleClickOutside = (e: MouseEvent) => {
            if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
                setIsOpen(false);
                setSearch('');
            }
        };
        document.addEventListener('mousedown', handleClickOutside);
        return () => document.removeEventListener('mousedown', handleClickOutside);
    }, []);

    const handleSelect = (country: Country) => {
        onChange(country.name);
        setIsOpen(false);
        setSearch('');
    };

    const handleClear = (e: React.MouseEvent) => {
        e.stopPropagation();
        onChange('');
        setIsOpen(false);
        setSearch('');
    };

    return (
        <div ref={containerRef} className={`relative ${className}`}>
            {/* Trigger button */}
            <button
                type="button"
                onClick={() => !disabled && setIsOpen(!isOpen)}
                disabled={disabled}
                className="input w-full flex items-center justify-between gap-2 text-left cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
            >
                <span className={`flex items-center gap-2 flex-1 truncate ${!selectedCountry ? 'text-n-muted' : 'text-n-text'}`}>
                    {selectedCountry ? (
                        <>
                            <span className="text-base leading-none">{selectedCountry.flag}</span>
                            <span className="text-sm">{selectedCountry.name}</span>
                            {selectedCountry.maritime && (
                                <Anchor className="w-3 h-3 text-n-accent-light flex-shrink-0" />
                            )}
                        </>
                    ) : (
                        <span className="text-sm">{effectivePlaceholder}</span>
                    )}
                </span>
                <div className="flex items-center gap-1">
                    {selectedCountry && !disabled && (
                        <button
                            type="button"
                            onClick={handleClear}
                            aria-label={t('common.clear')}
                            className="p-2.5 -m-2 rounded hover:bg-n-panel-alt transition-colors duration-150"
                        >
                            <X className="w-3.5 h-3.5 text-n-muted" />
                        </button>
                    )}
                    <ChevronDown className={`w-4 h-4 text-n-muted transition-transform duration-200 ${isOpen ? 'rotate-180' : ''}`} />
                </div>
            </button>

            {/* Dropdown */}
            <AnimatePresence>
                {isOpen && (
                    <motion.div
                        initial={{ opacity: 0, y: -4, scale: 0.98 }}
                        animate={{ opacity: 1, y: 0, scale: 1 }}
                        exit={{ opacity: 0, y: -4, scale: 0.98 }}
                        transition={{ duration: 0.15 }}
                        className="absolute z-50 mt-1 w-full rounded-lg overflow-hidden"
                        style={{
                            background: 'rgb(var(--n-panel))',
                            border: '1px solid rgb(var(--n-border))',
                            boxShadow: 'var(--n-shadow-panel)',
                        }}
                    >
                        {/* Search input */}
                        <div className="p-2 border-b border-n-border">
                            <div className="relative">
                                <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-n-muted" />
                                <input
                                    ref={searchInputRef}
                                    type="text"
                                    value={search}
                                    onChange={e => setSearch(e.target.value)}
                                    placeholder={t('countrySelect.searchPlaceholder')}
                                    className="w-full pl-8 pr-3 py-1.5 text-sm rounded-md bg-n-panel-alt text-n-text placeholder:text-n-muted border border-n-border focus:outline-none focus:border-n-accent/40"
                                />
                            </div>
                        </div>

                        {/* Options list */}
                        <div className="max-h-64 overflow-y-auto">
                            {filtered.length === 0 ? (
                                <div className="px-4 py-6 text-center text-sm text-n-muted">
                                    {t('countrySelect.noResults')}
                                </div>
                            ) : (
                                <>
                                    {/* Maritime countries section */}
                                    {maritimeCountries.length > 0 && (
                                        <>
                                            <div className="px-3 py-1.5 text-[10px] uppercase tracking-wider font-semibold text-n-accent-light flex items-center gap-1.5"
                                                 style={{ background: 'rgb(var(--n-accent) / 0.06)' }}>
                                                <Anchor className="w-3 h-3" />
                                                {t('countrySelect.maritimeGroup')}
                                            </div>
                                            {maritimeCountries.map(country => (
                                                <CountryOption
                                                    key={country.code}
                                                    country={country}
                                                    selected={selectedCountry?.code === country.code}
                                                    onSelect={handleSelect}
                                                />
                                            ))}
                                        </>
                                    )}

                                    {/* Other countries section */}
                                    {otherCountries.length > 0 && (
                                        <>
                                            {maritimeCountries.length > 0 && (
                                                <div className="px-3 py-1.5 text-[10px] uppercase tracking-wider font-semibold text-n-muted"
                                                     style={{ background: 'rgb(var(--n-panel-alt))' }}>
                                                    {t('countrySelect.allGroup')}
                                                </div>
                                            )}
                                            {otherCountries.map(country => (
                                                <CountryOption
                                                    key={country.code}
                                                    country={country}
                                                    selected={selectedCountry?.code === country.code}
                                                    onSelect={handleSelect}
                                                />
                                            ))}
                                        </>
                                    )}
                                </>
                            )}
                        </div>
                    </motion.div>
                )}
            </AnimatePresence>
        </div>
    );
}

function CountryOption({
    country,
    selected,
    onSelect,
}: {
    country: Country;
    selected: boolean;
    onSelect: (country: Country) => void;
}) {
    return (
        <button
            type="button"
            onClick={() => onSelect(country)}
            className={`w-full flex items-center gap-2.5 px-3 py-2 text-left text-sm transition-colors duration-150 ${
                selected
                    ? 'bg-n-accent/10 text-n-accent-light'
                    : 'text-n-text hover:bg-n-panel-alt'
            }`}
        >
            <span className="text-base leading-none">{country.flag}</span>
            <span className="flex-1 truncate">{country.name}</span>
            <span className="text-[10px] text-n-muted font-mono">{country.code}</span>
        </button>
    );
}
