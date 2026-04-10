import { useCallback } from 'react';
import { Question as HelpCircle } from '@phosphor-icons/react';
import { useOnboarding } from '../../hooks/useOnboarding';

interface HelpButtonProps {
    variant?: 'floating' | 'header';
}

export default function HelpButton({ variant = 'floating' }: HelpButtonProps) {
    const { restartTour } = useOnboarding();

    const handleClick = useCallback(() => {
        restartTour();
    }, [restartTour]);

    if (variant === 'header') {
        return (
            <button
                onClick={handleClick}
                className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-n-muted hover:text-n-text hover:bg-n-panel-alt/50 transition-all duration-200"
                title="Restart tour"
                aria-label="Restart tour"
            >
                <HelpCircle className="w-4 h-4" />
                <span className="text-xs font-medium hidden lg:inline">Help</span>
            </button>
        );
    }

    return (
        <button
            onClick={handleClick}
            className="fixed bottom-6 right-6 z-40 w-10 h-10 rounded-full flex items-center justify-center shadow-lg transition-all duration-200 hover:scale-105 hover:shadow-xl"
            style={{
                background: 'rgb(var(--n-accent))',
                boxShadow: '0 4px 14px rgb(var(--n-accent) / 0.4)',
            }}
            title="Restart tour"
            aria-label="Restart tour"
        >
            <HelpCircle className="w-5 h-5 text-white" />
        </button>
    );
}
