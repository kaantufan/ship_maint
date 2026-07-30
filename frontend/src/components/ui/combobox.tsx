import * as React from 'react';
import { useTranslation } from 'react-i18next';
import { cn } from '../../lib/utils';
import { CaretDown as ChevronDown, X, MagnifyingGlass as Search } from '@phosphor-icons/react';

/**
 * Neryth 4.0 Combobox Component
 * Autocomplete with search and multi-select support
 */

export interface ComboboxOption {
    value: string;
    label: string;
    disabled?: boolean;
}

export interface ComboboxProps {
    options: ComboboxOption[];
    value?: string | string[];
    onChange?: (value: string | string[]) => void;
    placeholder?: string;
    searchPlaceholder?: string;
    disabled?: boolean;
    multiple?: boolean;
    clearable?: boolean;
    className?: string;
    label?: string;
}

export function Combobox({
    options,
    value,
    onChange,
    placeholder,
    searchPlaceholder,
    disabled = false,
    multiple = false,
    clearable = false,
    className,
    label,
}: ComboboxProps) {
    const { t } = useTranslation();
    const [isOpen, setIsOpen] = React.useState(false);
    const [search, setSearch] = React.useState('');
    const containerRef = React.useRef<HTMLDivElement>(null);
    const inputRef = React.useRef<HTMLInputElement>(null);
    const labelId = React.useId();
    const dropdownId = React.useId();
    const resolvedPlaceholder = placeholder ?? t('common.select2');
    const resolvedSearchPlaceholder = searchPlaceholder ?? t('common.search');

    const selectedValues = multiple
        ? (value as string[]) || []
        : value
            ? [value as string]
            : [];

    const selectedOptions = options.filter((opt) => selectedValues.includes(opt.value));

    const filteredOptions = options.filter(
        (opt) =>
            opt.label.toLowerCase().includes(search.toLowerCase()) &&
            !selectedValues.includes(opt.value)
    );

    // Click outside to close
    React.useEffect(() => {
        const handleClickOutside = (event: MouseEvent) => {
            if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
                setIsOpen(false);
            }
        };

        if (isOpen) {
            document.addEventListener('mousedown', handleClickOutside);
            inputRef.current?.focus();
        }

        return () => {
            document.removeEventListener('mousedown', handleClickOutside);
        };
    }, [isOpen]);

    const handleSelect = (optionValue: string) => {
        if (multiple) {
            const newValues = [...selectedValues, optionValue];
            onChange?.(newValues);
        } else {
            onChange?.(optionValue);
            setIsOpen(false);
        }
        setSearch('');
    };

    const handleRemove = (optionValue: string) => {
        if (multiple) {
            const newValues = selectedValues.filter((v) => v !== optionValue);
            onChange?.(newValues);
        } else {
            onChange?.('');
        }
    };

    const handleClear = () => {
        if (multiple) {
            onChange?.([]);
        } else {
            onChange?.('');
        }
    };

    return (
        <div ref={containerRef} className={cn('relative', className)}>
            {label && (
                <span id={labelId} className="block text-sm font-medium text-[rgb(var(--n-text-1))] mb-1.5">
                    {label}
                </span>
            )}

            {/* Trigger / Input area */}
            <div
                onClick={() => !disabled && setIsOpen(!isOpen)}
                onKeyDown={(event) => {
                    if (event.target !== event.currentTarget) return;
                    if (disabled) return;
                    if (event.key === 'Escape') {
                        setIsOpen(false);
                        return;
                    }
                    if (event.key === 'Enter' || event.key === ' ' || event.key === 'ArrowDown') {
                        event.preventDefault();
                        setIsOpen(event.key === 'ArrowDown' ? true : !isOpen);
                    }
                }}
                role="combobox"
                tabIndex={disabled ? -1 : 0}
                aria-expanded={isOpen}
                aria-controls={isOpen ? dropdownId : undefined}
                aria-haspopup="listbox"
                aria-disabled={disabled}
                aria-labelledby={label ? labelId : undefined}
                aria-label={label ? undefined : resolvedPlaceholder}
                className={cn(
                    'min-h-[42px] px-3 py-2',
                    'rounded-lg',
                    'bg-[rgb(var(--n-panel-alt))]',
                    'border border-[rgb(var(--n-border))]/50',
                    'flex flex-wrap items-center gap-1.5',
                    'transition-colors',
                    !disabled && 'cursor-pointer hover:border-[rgb(var(--n-accent))]/30',
                    isOpen && 'border-[rgb(var(--n-accent))]/50 ring-2 ring-[rgb(var(--n-accent))]/20',
                    disabled && 'opacity-50 cursor-not-allowed'
                )}
            >
                {selectedOptions.length === 0 ? (
                    <span className="text-[rgb(var(--n-muted))] text-sm">{resolvedPlaceholder}</span>
                ) : (
                    selectedOptions.map((opt) => (
                        <span
                            key={opt.value}
                            className={cn(
                                'inline-flex items-center gap-1',
                                'px-2 py-0.5 rounded-md text-sm',
                                multiple
                                    ? 'bg-[rgb(var(--n-accent))]/10 text-[rgb(var(--n-accent))]'
                                    : 'text-[rgb(var(--n-text-0))]'
                            )}
                        >
                            {opt.label}
                            {multiple && (
                                <button
                                    type="button"
                                    onClick={(e) => {
                                        e.stopPropagation();
                                        handleRemove(opt.value);
                                    }}
                                    aria-label={`${t('common.remove')} ${opt.label}`}
                                    className="hover:text-[rgb(var(--n-crit))] transition-colors"
                                >
                                    <X size={14} />
                                </button>
                            )}
                        </span>
                    ))
                )}

                <div className="flex-1" />

                {clearable && selectedOptions.length > 0 && (
                    <button
                        type="button"
                        onClick={(e) => {
                            e.stopPropagation();
                            handleClear();
                        }}
                        aria-label={t('common.clear')}
                        className="p-1 text-[rgb(var(--n-muted))] hover:text-[rgb(var(--n-crit))] transition-colors"
                    >
                        <X size={16} />
                    </button>
                )}

                <ChevronDown
                    size={16}
                    className={cn(
                        'text-[rgb(var(--n-muted))] transition-transform',
                        isOpen && 'rotate-180'
                    )}
                />
            </div>

            {/* Dropdown */}
            {isOpen && (
                <div
                    id={dropdownId}
                    role="listbox"
                    aria-multiselectable={multiple || undefined}
                    className={cn(
                        'absolute z-50 w-full mt-1',
                        'rounded-xl',
                        'bg-[rgb(var(--n-panel))]',
                        'border border-[rgb(var(--n-border))]/50',
                        'shadow-dropdown',
                        'animate-slide-down'
                    )}
                >
                    {/* Search input */}
                    <div className="p-2 border-b border-[rgb(var(--n-border))]/30">
                        <div className="relative">
                            <Search
                                size={16}
                                className="absolute left-3 top-1/2 -translate-y-1/2 text-[rgb(var(--n-muted))]"
                            />
                            <input
                                ref={inputRef}
                                type="text"
                                value={search}
                                onChange={(e) => setSearch(e.target.value)}
                                placeholder={resolvedSearchPlaceholder}
                                aria-label={resolvedSearchPlaceholder}
                                className={cn(
                                    'w-full pl-9 pr-3 py-2',
                                    'rounded-lg text-sm',
                                    'bg-[rgb(var(--n-panel-alt))]',
                                    'text-[rgb(var(--n-text-0))]',
                                    'placeholder:text-[rgb(var(--n-muted))]',
                                    'focus:outline-none focus:ring-2 focus:ring-[rgb(var(--n-accent))]/30'
                                )}
                            />
                        </div>
                    </div>

                    {/* Options */}
                    <div className="max-h-60 overflow-y-auto p-1">
                        {filteredOptions.length === 0 ? (
                            <div className="px-3 py-4 text-sm text-[rgb(var(--n-muted))] text-center">
                                {t('common.noData')}
                            </div>
                        ) : (
                            filteredOptions.map((opt) => (
                                <button
                                    type="button"
                                    key={opt.value}
                                    onClick={() => handleSelect(opt.value)}
                                    disabled={opt.disabled}
                                    role="option"
                                    aria-selected={selectedValues.includes(opt.value)}
                                    className={cn(
                                        'w-full px-3 py-2 text-left',
                                        'rounded-lg text-sm',
                                        'transition-colors',
                                        'text-[rgb(var(--n-text-0))]',
                                        'hover:bg-[rgb(var(--n-panel-alt))]',
                                        opt.disabled && 'opacity-50 cursor-not-allowed'
                                    )}
                                >
                                    {opt.label}
                                </button>
                            ))
                        )}
                    </div>
                </div>
            )}
        </div>
    );
}

// Multi-select tag input
export interface TagInputProps extends Omit<React.InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange'> {
    value?: string[];
    onChange?: (value: string[]) => void;
    suggestions?: string[];
    placeholder?: string;
    maxTags?: number;
    label?: string;
}

export function TagInput({
    value = [],
    onChange,
    suggestions = [],
    placeholder,
    maxTags,
    label,
    className,
    ...props
}: TagInputProps) {
    const { t } = useTranslation();
    const [inputValue, setInputValue] = React.useState('');
    const [showSuggestions, setShowSuggestions] = React.useState(false);
    const inputRef = React.useRef<HTMLInputElement>(null);
    const generatedInputId = React.useId();
    const inputId = props.id ?? generatedInputId;
    const resolvedPlaceholder = placeholder ?? t('common.add');

    const addTag = (tag: string) => {
        const trimmed = tag.trim();
        if (trimmed && !value.includes(trimmed)) {
            if (!maxTags || value.length < maxTags) {
                onChange?.([...value, trimmed]);
            }
        }
        setInputValue('');
    };

    const removeTag = (tag: string) => {
        onChange?.(value.filter((t) => t !== tag));
    };

    const handleKeyDown = (e: React.KeyboardEvent) => {
        if (e.key === 'Enter' && inputValue) {
            e.preventDefault();
            addTag(inputValue);
        } else if (e.key === 'Backspace' && !inputValue && value.length > 0) {
            removeTag(value[value.length - 1]);
        }
    };

    const filteredSuggestions = suggestions.filter(
        (s) => s.toLowerCase().includes(inputValue.toLowerCase()) && !value.includes(s)
    );

    return (
        <div className={cn('relative', className)}>
            {label && (
                <label htmlFor={inputId} className="block text-sm font-medium text-[rgb(var(--n-text-1))] mb-1.5">
                    {label}
                </label>
            )}

            <div
                className={cn(
                    'min-h-[42px] px-3 py-2',
                    'rounded-lg',
                    'bg-[rgb(var(--n-panel-alt))]',
                    'border border-[rgb(var(--n-border))]/50',
                    'flex flex-wrap items-center gap-1.5',
                    'focus-within:border-[rgb(var(--n-accent))]/50 focus-within:ring-2 focus-within:ring-[rgb(var(--n-accent))]/20'
                )}
            >
                {value.map((tag) => (
                    <span
                        key={tag}
                        className={cn(
                            'inline-flex items-center gap-1',
                            'px-2 py-0.5 rounded-md text-sm',
                            'bg-[rgb(var(--n-accent))]/10 text-[rgb(var(--n-accent))]'
                        )}
                    >
                        {tag}
                        <button
                            type="button"
                            onClick={() => removeTag(tag)}
                            aria-label={`${t('common.remove')} ${tag}`}
                            className="hover:text-[rgb(var(--n-crit))] transition-colors"
                        >
                            <X size={14} />
                        </button>
                    </span>
                ))}

                {(!maxTags || value.length < maxTags) && (
                    <input
                        ref={inputRef}
                        id={inputId}
                        type="text"
                        value={inputValue}
                        onChange={(e) => {
                            setInputValue(e.target.value);
                            setShowSuggestions(true);
                        }}
                        onKeyDown={handleKeyDown}
                        onFocus={() => setShowSuggestions(true)}
                        placeholder={value.length === 0 ? resolvedPlaceholder : ''}
                        className={cn(
                            'flex-1 min-w-[80px] bg-transparent',
                            'text-sm text-[rgb(var(--n-text-0))]',
                            'placeholder:text-[rgb(var(--n-muted))]',
                            'focus:outline-none'
                        )}
                        {...props}
                    />
                )}
            </div>

            {/* Suggestions */}
            {showSuggestions && inputValue && filteredSuggestions.length > 0 && (
                <div
                    className={cn(
                        'absolute z-50 w-full mt-1',
                        'rounded-xl',
                        'bg-[rgb(var(--n-panel))]',
                        'border border-[rgb(var(--n-border))]/50',
                        'shadow-dropdown',
                        'animate-slide-down'
                    )}
                >
                    <div className="p-1">
                        {filteredSuggestions.map((suggestion) => (
                            <button
                                type="button"
                                key={suggestion}
                                onClick={() => {
                                    addTag(suggestion);
                                    setShowSuggestions(false);
                                }}
                                className={cn(
                                    'w-full px-3 py-2 text-left',
                                    'rounded-lg text-sm',
                                    'transition-colors',
                                    'text-[rgb(var(--n-text-0))]',
                                    'hover:bg-[rgb(var(--n-panel-alt))]'
                                )}
                            >
                                {suggestion}
                            </button>
                        ))}
                    </div>
                </div>
            )}
        </div>
    );
}
