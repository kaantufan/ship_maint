import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Lightbulb } from '@phosphor-icons/react';

/**
 * AuthTip — rotating one-line tips for the auth pages.
 * Reads the i18n `auth.tips` array, shuffles once, and crossfades through them.
 * Plain CSS opacity transition (starts visible) — no animation-library dependency.
 */
function shuffle<T>(arr: T[]): T[] {
    const a = [...arr];
    for (let i = a.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
}

interface AuthTipProps {
    intervalMs?: number;
    className?: string;
}

export default function AuthTip({ intervalMs = 7000, className = '' }: AuthTipProps) {
    const { t, i18n } = useTranslation();

    const tips = useMemo(() => {
        const raw = t('auth.tips', { returnObjects: true }) as unknown;
        const list = Array.isArray(raw) ? (raw as unknown[]).filter((s): s is string => typeof s === 'string') : [];
        return shuffle(list);
        // reshuffle when the language changes
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [i18n.language]);

    const [idx, setIdx] = useState(0);

    useEffect(() => {
        if (tips.length <= 1) return;
        const rotate = window.setInterval(() => {
            setIdx((i) => (i + 1) % tips.length);
        }, intervalMs);
        return () => clearInterval(rotate);
    }, [tips, intervalMs]);

    if (tips.length === 0) return null;

    return (
        <div className={`flex items-start gap-3 ${className}`}>
            <Lightbulb size={18} weight="duotone" className="text-n-accent flex-shrink-0 mt-0.5" aria-hidden="true" />
            <p
                key={idx}
                className="flex-1 min-h-[3em] text-sm text-n-text-sub leading-relaxed animate-fade-in"
                aria-live="polite"
            >
                {tips[idx]}
            </p>
        </div>
    );
}
