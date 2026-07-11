import { motion } from 'framer-motion';
import { useTranslation } from 'react-i18next';

interface HealthScoreGaugeProps {
    score: number;
    size?: 'sm' | 'md' | 'lg';
    showLabel?: boolean;
    className?: string;
}

function getScoreColor(score: number) {
    if (score > 80) return { stroke: 'rgb(var(--n-ok))', text: 'text-n-ok', bg: 'bg-n-ok/10', level: 'good' as const };
    if (score >= 50) return { stroke: 'rgb(var(--n-warn))', text: 'text-n-warn', bg: 'bg-n-warn/10', level: 'warning' as const };
    return { stroke: 'rgb(var(--n-crit))', text: 'text-n-crit', bg: 'bg-n-crit/10', level: 'critical' as const };
}

const sizeConfig = {
    sm: { width: 56, strokeWidth: 4, fontSize: 'text-sm', labelSize: 'text-[8px]' },
    md: { width: 80, strokeWidth: 5, fontSize: 'text-lg', labelSize: 'text-[10px]' },
    lg: { width: 120, strokeWidth: 6, fontSize: 'text-2xl', labelSize: 'text-xs' },
};

export default function HealthScoreGauge({ score, size = 'md', showLabel = true, className = '' }: HealthScoreGaugeProps) {
    const { t } = useTranslation();
    const config = sizeConfig[size];
    const radius = (config.width - config.strokeWidth * 2) / 2;
    const circumference = 2 * Math.PI * radius;
    const progress = Math.max(0, Math.min(100, score)) / 100;
    const dashOffset = circumference * (1 - progress);
    const color = getScoreColor(score);

    return (
        <div className={`relative inline-flex items-center justify-center ${className}`} style={{ width: config.width, height: config.width }}>
            <svg width={config.width} height={config.width} className="-rotate-90">
                {/* Background circle */}
                <circle
                    cx={config.width / 2}
                    cy={config.width / 2}
                    r={radius}
                    fill="none"
                    stroke="currentColor"
                    strokeWidth={config.strokeWidth}
                    className="text-n-muted/40"
                />
                {/* Progress circle */}
                <motion.circle
                    cx={config.width / 2}
                    cy={config.width / 2}
                    r={radius}
                    fill="none"
                    stroke={color.stroke}
                    strokeWidth={config.strokeWidth}
                    strokeLinecap="round"
                    strokeDasharray={circumference}
                    initial={{ strokeDashoffset: circumference }}
                    animate={{ strokeDashoffset: dashOffset }}
                    transition={{ duration: 1, ease: 'easeOut' }}
                />
            </svg>
            {/* Center text */}
            <div className="absolute inset-0 flex flex-col items-center justify-center">
                <span className={`font-bold ${config.fontSize} ${color.text}`}>{Math.round(score)}</span>
                {showLabel && (
                    <span className={`${config.labelSize} font-medium text-n-muted uppercase tracking-wider`}>
                        {t(`fleet.severity.${color.level}`)}
                    </span>
                )}
            </div>
        </div>
    );
}

export { getScoreColor };
