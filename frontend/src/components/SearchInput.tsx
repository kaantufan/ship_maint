import { useEffect, useRef, useState } from 'react';
import { MagnifyingGlass as Search } from '@phosphor-icons/react';

interface SearchInputProps {
    value: string;
    onChange: (value: string) => void;
    placeholder: string;
    className?: string;
    /** For pages that query the server: tell the page once typing pauses instead of on every key. */
    debounceMs?: number;
}

export default function SearchInput({ value, onChange, placeholder, className = '', debounceMs = 0 }: SearchInputProps) {
    const [draft, setDraft] = useState(value);
    const onChangeRef = useRef(onChange);
    onChangeRef.current = onChange;

    useEffect(() => { setDraft(value); }, [value]);
    useEffect(() => {
        if (debounceMs <= 0 || draft === value) return undefined;
        const timer = setTimeout(() => onChangeRef.current(draft), debounceMs);
        return () => clearTimeout(timer);
    }, [draft, value, debounceMs]);

    return (
        <div className={`relative max-w-md ${className}`}>
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-n-muted pointer-events-none" />
            <input
                type="text"
                value={draft}
                onChange={(e) => {
                    setDraft(e.target.value);
                    if (debounceMs <= 0) onChange(e.target.value);
                }}
                placeholder={placeholder}
                aria-label={placeholder}
                className="input !pl-10"
            />
        </div>
    );
}
