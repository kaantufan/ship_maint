import { Moon, Sun } from 'lucide-react';
import { motion } from 'framer-motion';
import { useTheme } from '../hooks/useTheme';

export default function ThemeToggle({ collapsed = false }: { collapsed?: boolean }) {
    const { resolvedTheme, toggleTheme } = useTheme();
    const isDark = resolvedTheme === 'dark';

    return (
        <button
            onClick={toggleTheme}
            className={`relative flex items-center gap-2 rounded-xl transition-all duration-200 focus:outline-none focus:ring-2 focus:ring-primary-500/40 ${
                collapsed 
                    ? 'p-2.5 justify-center' 
                    : 'px-3 py-2.5'
            } ${
                isDark 
                    ? 'bg-zinc-700/50 text-amber-300 hover:bg-zinc-600/50' 
                    : 'bg-stone-100 text-stone-600 hover:bg-stone-200 dark:bg-zinc-700 dark:text-zinc-300'
            }`}
            title={isDark ? 'Açık temaya geç' : 'Koyu temaya geç'}
        >
            <motion.div
                initial={false}
                animate={{ rotate: isDark ? 0 : 180, scale: 1 }}
                transition={{ duration: 0.3, type: 'spring', stiffness: 200 }}
            >
                {isDark ? <Moon size={18} /> : <Sun size={18} />}
            </motion.div>
            {!collapsed && (
                <span className="text-sm font-medium">
                    {isDark ? 'Koyu Tema' : 'Açık Tema'}
                </span>
            )}
        </button>
    );
}
