import { useState, useRef, useEffect, useLayoutEffect, useCallback } from 'react';
import { Info } from '@phosphor-icons/react';
import { useTranslation } from 'react-i18next';

interface HintButtonProps {
    hint: string;
}

/**
 * Premium Help System — glass popover with "What is this?" header.
 * Neryth 3.0: fade + 8px slide animation, glass surface, max 300px.
 */
export default function HintButton({ hint }: HintButtonProps) {
    const { t } = useTranslation();
    const [isOpen, setIsOpen] = useState(false);
    const [alignRight, setAlignRight] = useState(false);
    const ref = useRef<HTMLDivElement>(null);

    useEffect(() => {
        if (!isOpen) return;
        const handler = (e: MouseEvent) => {
            if (ref.current && !ref.current.contains(e.target as Node)) {
                setIsOpen(false);
            }
        };
        document.addEventListener('mousedown', handler);
        return () => document.removeEventListener('mousedown', handler);
    }, [isOpen]);

    const checkBounds = useCallback(() => {
        if (!ref.current) return;
        const rect = ref.current.getBoundingClientRect();
        const popupWidth = 300;
        const spaceRight = window.innerWidth - rect.left;
        setAlignRight(spaceRight < popupWidth + 16);
    }, []);

    useLayoutEffect(() => {
        if (isOpen) checkBounds();
    }, [isOpen, checkBounds]);

    return (
        <div ref={ref} className="relative inline-flex">
            <button
                onClick={() => setIsOpen((o) => !o)}
                className={`
                    w-[18px] h-[18px] rounded-full flex items-center justify-center
                    transition-all duration-180
                    ${isOpen
                        ? 'text-n-accent'
                        : 'text-n-muted hover:text-n-accent'
                    }
                `}
                style={{
                    border: isOpen
                        ? '1px solid rgb(var(--n-accent) / 0.35)'
                        : '1px solid var(--n-stroke-soft)',
                    background: isOpen ? 'rgb(var(--n-accent) / 0.10)' : 'transparent',
                }}
                title={t('common.info')}
                type="button"
            >
                <Info size={11} weight="bold" />
            </button>

            {isOpen && (
                <div
                    className={`
                        absolute z-50 top-full mt-2.5
                        w-[300px] max-w-[calc(100vw-2rem)]
                        hint-glass animate-slide-up
                        ${alignRight ? 'right-0' : 'left-0'}
                    `}
                >
                    {/* Header */}
                    <div className="px-4 py-2.5 flex items-center gap-2"
                         style={{ borderBottom: '1px solid var(--n-stroke-soft)' }}>
                        <div className="w-4 h-4 rounded-full flex items-center justify-center flex-shrink-0"
                             style={{ background: 'rgb(var(--n-accent) / 0.18)', border: '1px solid rgb(var(--n-accent) / 0.28)' }}>
                            <Info size={9} className="text-n-accent" weight="bold" />
                        </div>
                        <span className="text-xs font-semibold tracking-wide text-n-accent">
                            {t('hint.whatIsThis')}
                        </span>
                    </div>
                    {/* Content */}
                    <div className="px-4 py-3 text-[13px] leading-relaxed text-n-text-sub">
                        {hint}
                    </div>
                </div>
            )}
        </div>
    );
}
