import { Moon, Sun } from '@phosphor-icons/react';
import { useTranslation } from 'react-i18next';
import { useTheme } from '../hooks/useTheme';

export default function ThemeToggle({ collapsed = false }: { collapsed?: boolean }) {
    const { t } = useTranslation();
    const { resolvedTheme, toggleTheme } = useTheme();
    const isDark = resolvedTheme === 'dark';

    return (
        <button
            onClick={toggleTheme}
            className={`relative flex items-center gap-2 rounded-lg transition-all duration-200 focus:outline-none focus:ring-2 focus:ring-n-accent/30 ${
                collapsed
                    ? 'min-h-11 min-w-11 p-2.5 justify-center'
                    : 'px-3 py-2.5'
            } ${
                isDark
                    ? 'bg-n-panel-alt text-n-accent-light hover:bg-n-border/50'
                    : 'bg-n-panel-alt text-n-accent hover:bg-n-border/30'
            }`}
            title={isDark ? t('settings.switchToLightTheme') : t('settings.switchToDarkTheme')}
        >
            <div className="transition-transform duration-200 ease-maritime">
                {isDark ? <Moon size={18} /> : <Sun size={18} />}
            </div>
            {!collapsed && (
                <span className="text-sm font-medium">
                    {isDark ? t('settings.themeDark') : t('settings.themeLight')}
                </span>
            )}
        </button>
    );
}
