import { motion } from 'framer-motion';
import type { Icon as LucideIcon } from '@phosphor-icons/react';
import type { FC } from 'react';
import NumberTicker from './NumberTicker';
import SparklineChart from './SparklineChart';
import StatTrend from './StatTrend';

interface MetricCardProps {
    title: string;
    value: number;
    trend?: number;
    icon: LucideIcon;
    sparklineData?: number[];
    loading?: boolean;
    prefix?: string;
    suffix?: string;
    decimals?: number;
    className?: string;
}

const MetricCard: FC<MetricCardProps> = ({
    title,
    value,
    trend,
    icon: Icon,
    sparklineData,
    loading = false,
    prefix = '',
    suffix = '',
    decimals = 0,
    className = '',
}) => {
    return (
        <motion.div
            className={`
                relative overflow-hidden rounded-xl
                bg-white/5 backdrop-blur-md
                border border-white/10
                p-5
                hover:bg-white/10 hover:scale-[1.02]
                transition-all duration-300
                group
                ${className}
            `}
            initial={{ opacity: 0, y: 20 }}
            animate={{ opacity: 1, y: 0 }}
            whileHover={{ y: -2 }}
            transition={{ duration: 0.3 }}
            role="article"
            aria-label={`${title}: ${prefix}${value}${suffix}`}
        >
            {/* Gold accent glow */}
            <div className="absolute -right-10 -top-10 w-32 h-32 bg-amber-500/10 rounded-full blur-3xl group-hover:bg-amber-500/20 transition-all duration-500" aria-hidden="true" />

            {/* Content */}
            <div className="relative z-10">
                {/* Header */}
                <div className="flex items-center justify-between mb-3">
                    <div className="flex items-center gap-3">
                        <div className="w-10 h-10 rounded-lg bg-amber-500/10 flex items-center justify-center" aria-hidden="true">
                            <Icon className="w-5 h-5 text-amber-500" />
                        </div>
                        <span className="text-sm text-zinc-400 font-medium">{title}</span>
                    </div>
                    {trend !== undefined && <StatTrend value={trend} />}
                </div>

                {/* Value */}
                <div className="mb-3">
                    {loading ? (
                        <div className="h-8 w-24 bg-white/10 rounded animate-pulse" role="progressbar" aria-label="Loading..." />
                    ) : (
                        <NumberTicker
                            value={value}
                            decimals={decimals}
                            prefix={prefix}
                            suffix={suffix}
                            className="text-2xl font-bold text-zinc-50"
                        />
                    )}
                </div>

                {/* Sparkline */}
                {sparklineData && sparklineData.length > 0 && (
                    <SparklineChart
                        data={sparklineData}
                        height={40}
                        className="mt-2"
                    />
                )}
            </div>

            {/* Bottom accent line */}
            <div className="absolute bottom-0 left-0 right-0 h-0.5 bg-gradient-to-r from-transparent via-amber-500/50 to-transparent opacity-0 group-hover:opacity-100 transition-opacity duration-300" aria-hidden="true" />
        </motion.div>
    );
};

export default MetricCard;
export type { MetricCardProps };
