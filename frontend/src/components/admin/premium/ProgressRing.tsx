import { motion } from 'framer-motion';
import type { FC } from 'react';

interface ProgressRingProps {
    value: number;
    size?: number;
    strokeWidth?: number;
    color?: string;
    bgColor?: string;
    showValue?: boolean;
    className?: string;
}

const ProgressRing: FC<ProgressRingProps> = ({
    value,
    size = 60,
    strokeWidth = 4,
    color = '#f59e0b',
    bgColor = 'rgba(255,255,255,0.1)',
    showValue = true,
    className = '',
}) => {
    const radius = (size - strokeWidth) / 2;
    const circumference = radius * 2 * Math.PI;
    const progress = Math.min(Math.max(value, 0), 100);
    const strokeDashoffset = circumference - (progress / 100) * circumference;

    return (
        <div className={`relative inline-flex items-center justify-center ${className}`} style={{ width: size, height: size }}>
            <svg
                width={size}
                height={size}
                viewBox={`0 0 ${size} ${size}`}
                className="-rotate-90"
            >
                {/* Background circle */}
                <circle
                    cx={size / 2}
                    cy={size / 2}
                    r={radius}
                    fill="none"
                    stroke={bgColor}
                    strokeWidth={strokeWidth}
                />
                {/* Progress circle */}
                <motion.circle
                    cx={size / 2}
                    cy={size / 2}
                    r={radius}
                    fill="none"
                    stroke={color}
                    strokeWidth={strokeWidth}
                    strokeLinecap="round"
                    strokeDasharray={circumference}
                    initial={{ strokeDashoffset: circumference }}
                    animate={{ strokeDashoffset }}
                    transition={{ duration: 1.5, ease: 'easeOut' }}
                    style={{
                        filter: `drop-shadow(0 0 4px ${color}40)`,
                    }}
                />
            </svg>
            {showValue && (
                <motion.span
                    className="absolute inset-0 flex items-center justify-center text-sm font-semibold"
                    style={{ color }}
                    initial={{ opacity: 0, scale: 0.5 }}
                    animate={{ opacity: 1, scale: 1 }}
                    transition={{ delay: 0.5, duration: 0.3 }}
                    aria-label={`${Math.round(progress)}% complete`}
                >
                    {Math.round(progress)}%
                </motion.span>
            )}
        </div>
    );
};

export default ProgressRing;
export type { ProgressRingProps };
