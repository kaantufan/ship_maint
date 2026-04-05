import type { FC } from 'react';

interface ActivityPulseProps {
    active: boolean;
    size?: 'sm' | 'md' | 'lg';
    className?: string;
}

const sizeMap = {
    sm: { dot: 6, ring: 12 },
    md: { dot: 10, ring: 20 },
    lg: { dot: 14, ring: 28 },
};

const ActivityPulse: FC<ActivityPulseProps> = ({
    active,
    size = 'md',
    className = '',
}) => {
    const { dot, ring } = sizeMap[size];
    const colorClass = active ? 'bg-amber-500' : 'bg-zinc-500';
    const glowClass = active ? 'shadow-[0_0_8px_rgba(245,158,11,0.6)]' : '';

    return (
        <span className={`relative inline-flex ${className}`} aria-label={active ? 'Active now' : 'Inactive'} role="status">
            {/* Pulse rings */}
            {active && (
                <>
                    <span
                        className="animate-ping absolute inline-flex h-full w-full rounded-full bg-amber-400 opacity-20"
                        style={{ width: ring, height: ring, left: -(ring - dot) / 2, top: -(ring - dot) / 2 }}
                    />
                    <span
                        className="animate-pulse absolute inline-flex h-full w-full rounded-full bg-amber-500 opacity-10"
                        style={{ width: ring, height: ring, left: -(ring - dot) / 2, top: -(ring - dot) / 2 }}
                    />
                </>
            )}
            {/* Center dot */}
            <span
                className={`relative inline-flex rounded-full ${colorClass} ${glowClass} transition-all duration-300`}
                style={{ width: dot, height: dot }}
            />
        </span>
    );
};

export default ActivityPulse;
export type { ActivityPulseProps };
