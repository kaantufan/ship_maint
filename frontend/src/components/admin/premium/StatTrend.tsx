import { ArrowUpRight, ArrowDownRight, Minus } from '@phosphor-icons/react';
import { motion } from 'framer-motion';
import type { FC } from 'react';

interface StatTrendProps {
    value: number;
    showIcon?: boolean;
    className?: string;
}

const StatTrend: FC<StatTrendProps> = ({
    value,
    showIcon = true,
    className = '',
}) => {
    const isPositive = value > 0;
    const isNegative = value < 0;

    const colorClass = isPositive
        ? 'text-emerald-400 bg-emerald-400/10'
        : isNegative
            ? 'text-rose-400 bg-rose-400/10'
            : 'text-zinc-400 bg-zinc-400/10';

    const Icon = isPositive ? ArrowUpRight : isNegative ? ArrowDownRight : Minus;
    const trendLabel = isPositive ? 'Increase' : isNegative ? 'Decrease' : 'No change';

    const formattedValue = `${Math.abs(value).toFixed(1)}%`;

    return (
        <motion.div
            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-medium ${colorClass} ${className}`}
            initial={{ opacity: 0, scale: 0.8 }}
            animate={{ opacity: 1, scale: 1 }}
            transition={{ duration: 0.3 }}
            aria-label={`${trendLabel}: ${formattedValue}`}
            role="status"
        >
            {showIcon && <Icon className="w-3 h-3" aria-hidden="true" />}
            <span>{formattedValue}</span>
        </motion.div>
    );
};

export default StatTrend;
export type { StatTrendProps };
