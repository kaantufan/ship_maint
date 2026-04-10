import { motion } from 'framer-motion';
import { useTranslation } from 'react-i18next';
import {
    Clock,
    Warning as AlertTriangle,
    TrendUp as TrendingUp,
    TrendDown as TrendingDown,
    Pulse as Activity,
    Wrench,
} from '@phosphor-icons/react';
import { Card, CardHeader, CardContent } from '../ui/card';
import { Badge } from '../ui/badge';
import Skeleton from '../ui/Skeleton';
import { cn } from '../../lib/utils';
import type { PredictionData } from '../../types/sensors';

interface PredictionCardProps {
    prediction: PredictionData | null;
    loading?: boolean;
    error?: Error | null;
    className?: string;
}

const TREND_ICONS = {
    IMPROVING: TrendingUp,
    STABLE: Activity,
    DEGRADING: TrendingDown,
    CRITICAL: AlertTriangle,
};

const TREND_COLORS = {
    IMPROVING: 'text-[rgb(var(--n-ok))]',
    STABLE: 'text-[rgb(var(--n-accent))]',
    DEGRADING: 'text-[rgb(var(--n-warn))]',
    CRITICAL: 'text-[rgb(var(--n-crit))]',
};

const TREND_BADGE_VARIANTS = {
    IMPROVING: 'success' as const,
    STABLE: 'default' as const,
    DEGRADING: 'warning' as const,
    CRITICAL: 'danger' as const,
};

export function PredictionCard({ prediction, loading, error, className }: PredictionCardProps) {
    const { t } = useTranslation();

    if (loading) {
        return (
            <Card variant="elevated" className={className}>
                <CardHeader title={t('sensors.predictions')} icon={<Activity className="w-5 h-5" />} />
                <CardContent className="space-y-4">
                    <Skeleton variant="stat" />
                    <Skeleton variant="text" count={3} />
                </CardContent>
            </Card>
        );
    }

    if (error || !prediction) {
        return (
            <Card variant="elevated" className={className}>
                <CardHeader title={t('sensors.predictions')} icon={<Activity className="w-5 h-5" />} />
                <CardContent>
                    <div className="flex flex-col items-center justify-center py-6 text-center">
                        <AlertTriangle className="w-8 h-8 text-[rgb(var(--n-warn))] mb-2" />
                        <p className="text-sm text-[rgb(var(--n-muted))]">
                            {error ? t('sensors.predictionError') : t('sensors.noPredictionData')}
                        </p>
                    </div>
                </CardContent>
            </Card>
        );
    }

    const TrendIcon = TREND_ICONS[prediction.trend];
    const trendColor = TREND_COLORS[prediction.trend];
    const healthScoreColor = prediction.healthScore >= 80
        ? 'text-[rgb(var(--n-ok))]'
        : prediction.healthScore >= 60
            ? 'text-[rgb(var(--n-warn))]'
            : 'text-[rgb(var(--n-crit))]';

    return (
        <Card variant="elevated" className={cn('overflow-hidden', className)}>
            <CardHeader
                title={t('sensors.predictions')}
                description={t('sensors.predictionDescription')}
                icon={<Activity className="w-5 h-5" />}
                action={
                    <Badge variant={TREND_BADGE_VARIANTS[prediction.trend]}>
                        {t(`sensors.trends.${prediction.trend.toLowerCase()}`)}
                    </Badge>
                }
            />
            <CardContent className="space-y-6">
                {/* Health Score Gauge */}
                <div className="flex items-center justify-center">
                    <div className="relative">
                        <svg className="w-32 h-32 transform -rotate-90">
                            {/* Background circle */}
                            <circle
                                cx="64"
                                cy="64"
                                r="56"
                                fill="none"
                                stroke="rgb(var(--n-panel-alt))"
                                strokeWidth="12"
                            />
                            {/* Progress circle */}
                            <circle
                                cx="64"
                                cy="64"
                                r="56"
                                fill="none"
                                stroke="currentColor"
                                strokeWidth="12"
                                strokeLinecap="round"
                                strokeDasharray={`${prediction.healthScore * 3.52} 351.86`}
                                className={cn('transition-all duration-1000', healthScoreColor)}
                            />
                        </svg>
                        <div className="absolute inset-0 flex flex-col items-center justify-center">
                            <span className={cn('text-3xl font-bold', healthScoreColor)}>
                                {Math.round(prediction.healthScore)}
                            </span>
                            <span className="text-xs text-[rgb(var(--n-muted))]">/ 100</span>
                        </div>
                    </div>
                </div>

                {/* Stats Grid */}
                <div className="grid grid-cols-2 gap-3">
                    {/* MTBF */}
                    <motion.div
                        initial={{ opacity: 0, y: 10 }}
                        animate={{ opacity: 1, y: 0 }}
                        transition={{ delay: 0.1 }}
                        className="bg-[rgb(var(--n-panel-alt))]/50 rounded-lg p-3"
                    >
                        <div className="flex items-center gap-2 text-[rgb(var(--n-muted))] mb-1">
                            <Clock className="w-4 h-4" />
                            <span className="text-xs">{t('sensors.mtbf')}</span>
                        </div>
                        <p className="text-lg font-semibold text-[rgb(var(--n-text-0))]">
                            {prediction.mtbf.toFixed(1)}h
                        </p>
                        <p className="text-xs text-[rgb(var(--n-muted))]">
                            {t('sensors.confidence')}: {Math.round(prediction.mtbfConfidence * 100)}%
                        </p>
                    </motion.div>

                    {/* Failure Probability */}
                    <motion.div
                        initial={{ opacity: 0, y: 10 }}
                        animate={{ opacity: 1, y: 0 }}
                        transition={{ delay: 0.15 }}
                        className="bg-[rgb(var(--n-panel-alt))]/50 rounded-lg p-3"
                    >
                        <div className="flex items-center gap-2 text-[rgb(var(--n-muted))] mb-1">
                            <AlertTriangle className="w-4 h-4" />
                            <span className="text-xs">{t('sensors.failureProbability')}</span>
                        </div>
                        <p className={cn('text-lg font-semibold', prediction.failureProbability > 0.5 ? 'text-[rgb(var(--n-crit))]' : 'text-[rgb(var(--n-text-0))]')}>
                            {(prediction.failureProbability * 100).toFixed(1)}%
                        </p>
                        <div className="w-full bg-[rgb(var(--n-panel-alt))] rounded-full h-1.5 mt-1">
                            <div
                                className={cn(
                                    'h-1.5 rounded-full transition-all duration-500',
                                    prediction.failureProbability > 0.7
                                        ? 'bg-[rgb(var(--n-crit))]'
                                        : prediction.failureProbability > 0.3
                                            ? 'bg-[rgb(var(--n-warn))]'
                                            : 'bg-[rgb(var(--n-ok))]'
                                )}
                                style={{ width: `${prediction.failureProbability * 100}%` }}
                            />
                        </div>
                    </motion.div>

                    {/* Next Maintenance */}
                    <motion.div
                        initial={{ opacity: 0, y: 10 }}
                        animate={{ opacity: 1, y: 0 }}
                        transition={{ delay: 0.2 }}
                        className="bg-[rgb(var(--n-panel-alt))]/50 rounded-lg p-3 col-span-2"
                    >
                        <div className="flex items-center gap-2 text-[rgb(var(--n-muted))] mb-1">
                            <Wrench className="w-4 h-4" />
                            <span className="text-xs">{t('sensors.nextMaintenance')}</span>
                        </div>
                        <div className="flex items-center justify-between">
                            <p className="text-lg font-semibold text-[rgb(var(--n-text-0))]">
                                {prediction.daysUntilMaintenance !== null
                                    ? t('sensors.daysCount', { count: prediction.daysUntilMaintenance })
                                    : t('sensors.unknown')}
                            </p>
                            <TrendIcon className={cn('w-5 h-5', trendColor)} />
                        </div>
                        {prediction.estimatedFailureDate && (
                            <p className="text-xs text-[rgb(var(--n-muted))] mt-1">
                                {t('sensors.estimatedDate')}: {new Date(prediction.estimatedFailureDate).toLocaleDateString()}
                            </p>
                        )}
                    </motion.div>
                </div>

                {/* Recommendations */}
                {prediction.recommendations.length > 0 && (
                    <motion.div
                        initial={{ opacity: 0, y: 10 }}
                        animate={{ opacity: 1, y: 0 }}
                        transition={{ delay: 0.25 }}
                        className="bg-[rgb(var(--n-accent))]/5 border border-[rgb(var(--n-accent))]/20 rounded-lg p-3"
                    >
                        <p className="text-xs font-medium text-[rgb(var(--n-accent))] mb-2">
                            {t('sensors.recommendations')}
                        </p>
                        <ul className="space-y-1">
                            {prediction.recommendations.map((rec, idx) => (
                                <li key={idx} className="text-xs text-[rgb(var(--n-text-1))] flex items-start gap-1.5">
                                    <span className="text-[rgb(var(--n-accent))] mt-0.5">•</span>
                                    {rec}
                                </li>
                            ))}
                        </ul>
                    </motion.div>
                )}
            </CardContent>
        </Card>
    );
}
