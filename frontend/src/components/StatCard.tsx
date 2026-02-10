import { ReactNode } from 'react';
import { motion } from 'framer-motion';
import { LucideIcon, TrendingUp, TrendingDown, Minus } from 'lucide-react';

interface StatCardProps {
    title: string;
    value: number | string;
    icon: LucideIcon;
    color: 'blue' | 'green' | 'amber' | 'red' | 'purple' | 'cyan';
    trend?: { value: number; label?: string };
    subtitle?: string;
    onClick?: () => void;
    delay?: number;
    children?: ReactNode;
}

const colorMap = {
    blue: {
        iconBg: 'border border-stone-200 dark:border-zinc-700',
        iconColor: 'text-blue-600 dark:text-blue-400',
        trendUp: 'text-emerald-600',
        trendDown: 'text-red-500',
    },
    green: {
        iconBg: 'border border-stone-200 dark:border-zinc-700',
        iconColor: 'text-emerald-600 dark:text-emerald-400',
        trendUp: 'text-emerald-600',
        trendDown: 'text-red-500',
    },
    amber: {
        iconBg: 'border border-stone-200 dark:border-zinc-700',
        iconColor: 'text-amber-600 dark:text-amber-400',
        trendUp: 'text-emerald-600',
        trendDown: 'text-red-500',
    },
    red: {
        iconBg: 'border border-stone-200 dark:border-zinc-700',
        iconColor: 'text-red-600 dark:text-red-400',
        trendUp: 'text-emerald-600',
        trendDown: 'text-red-500',
    },
    purple: {
        iconBg: 'border border-stone-200 dark:border-zinc-700',
        iconColor: 'text-purple-600 dark:text-purple-400',
        trendUp: 'text-emerald-600',
        trendDown: 'text-red-500',
    },
    cyan: {
        iconBg: 'border border-stone-200 dark:border-zinc-700',
        iconColor: 'text-primary-700 dark:text-primary-400',
        trendUp: 'text-emerald-600',
        trendDown: 'text-red-500',
    },
};

export default function StatCard({ title, value, icon: Icon, color, trend, subtitle, onClick, delay = 0 }: StatCardProps) {
    const colors = colorMap[color];

    return (
        <motion.div
            initial={{ opacity: 0, y: 16 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.4, delay, ease: [0.25, 0.46, 0.45, 0.94] }}
            onClick={onClick}
            className={`
                group relative bg-white dark:bg-zinc-800 rounded-xl border border-stone-200 dark:border-zinc-700/60 
                p-5 transition-all duration-200
                ${onClick ? 'cursor-pointer hover:border-stone-300 dark:hover:border-zinc-600 active:scale-[0.98]' : 'shadow-stat'}
            `}
        >
            <div className="flex items-start justify-between">
                <div className="flex-1 min-w-0">
                    <p className="text-sm font-medium text-stone-500 dark:text-stone-400 truncate">{title}</p>
                    <p className="mt-2 text-2xl font-bold text-stone-900 dark:text-white tracking-tight">
                        {typeof value === 'number' ? value.toLocaleString('tr-TR') : value}
                    </p>
                    {trend && (
                        <div className="mt-2 flex items-center gap-1">
                            {trend.value > 0 ? (
                                <TrendingUp size={14} className={colors.trendUp} />
                            ) : trend.value < 0 ? (
                                <TrendingDown size={14} className={colors.trendDown} />
                            ) : (
                                <Minus size={14} className="text-stone-400" />
                            )}
                            <span className={`text-xs font-semibold ${
                                trend.value > 0 ? colors.trendUp : trend.value < 0 ? colors.trendDown : 'text-stone-400'
                            }`}>
                                {trend.value > 0 ? '+' : ''}{trend.value}%
                            </span>
                            {trend.label && (
                                <span className="text-xs text-stone-400 dark:text-stone-500 ml-0.5">{trend.label}</span>
                            )}
                        </div>
                    )}
                    {subtitle && !trend && (
                        <p className="mt-1.5 text-xs text-stone-400 dark:text-stone-500">{subtitle}</p>
                    )}
                </div>
                <div className={`flex-shrink-0 p-2.5 rounded-lg ${colors.iconBg} transition-transform duration-200 group-hover:scale-110`}>
                    <Icon size={22} className={colors.iconColor} strokeWidth={1.8} />
                </div>
            </div>
        </motion.div>
    );
}
