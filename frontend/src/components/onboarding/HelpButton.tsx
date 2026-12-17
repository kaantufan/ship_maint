import { useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { Question as HelpCircle } from '@phosphor-icons/react';
import { useOnboarding } from '../../hooks/useOnboarding';

interface HelpButtonProps {
    variant?: 'floating' | 'header';
}

export default function HelpButton({ variant = 'floating' }: HelpButtonProps) {
    const { t } = useTranslation();
    const { restartTour } = useOnboarding();

    const handleClick = useCallback(() => {
        restartTour();
    }, [restartTour]);

    if (variant === 'header') {
        return (
            <button
                onClick={handleClick}
                className="min-h-11 min-w-11 flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-lg text-n-muted hover:text-n-text hover:bg-n-panel-alt/50 transition-all duration-200"
                title={t('onboarding.restartTour')}
                aria-label={t('onboarding.restartTour')}
            >
                <HelpCircle className="w-4 h-4" />
                <span className="text-xs font-medium hidden xl:inline">{t('onboarding.tourLabel')}</span>
            </button>
        );
    }

    return (
        <button
            onClick={handleClick}
            className="fixed bottom-6 right-6 z-40 w-10 h-10 rounded-full flex items-center justify-center shadow-lg transition-colors duration-200 active:translate-y-px"
            style={{
                background: 'rgb(var(--n-accent))',
                boxShadow: 'var(--n-shadow-panel)',
            }}
            title={t('onboarding.restartTour')}
            aria-label={t('onboarding.restartTour')}
        >
            <HelpCircle className="w-5 h-5 text-white" />
        </button>
    );
}
