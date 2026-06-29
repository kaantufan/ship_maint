interface SkeletonProps {
    variant?: 'text' | 'card' | 'table-row' | 'stat' | 'circle';
    width?: string;
    height?: string;
    count?: number;
    className?: string;
}

export default function Skeleton({ variant = 'text', width, height, count = 1, className = '' }: SkeletonProps) {
    const baseClass = 'skeleton';

    const variants: Record<string, string> = {
        text: 'h-4 rounded-lg',
        card: 'h-32 rounded-card',
        'table-row': 'h-12 rounded-lg',
        stat: 'h-20 rounded-card',
        circle: 'rounded-full',
    };

    const defaultSizes: Record<string, { w?: string; h?: string }> = {
        text: { w: '100%', h: '16px' },
        card: { w: '100%', h: '128px' },
        'table-row': { w: '100%', h: '48px' },
        stat: { w: '100%', h: '80px' },
        circle: { w: '40px', h: '40px' },
    };

    const items = Array.from({ length: count });

    return (
        <>
            {items.map((_, i) => (
                <div
                    key={i}
                    className={`${baseClass} ${variants[variant]} ${className}`}
                    style={{
                        width: width || defaultSizes[variant]?.w,
                        height: height || defaultSizes[variant]?.h,
                    }}
                />
            ))}
        </>
    );
}

/** Pre-composed skeleton layouts for common page patterns */
export function TableSkeleton({ rows = 5 }: { rows?: number }) {
    return (
        <div className="animate-pulse">
            <div className="h-12 border-b" style={{ background: 'rgb(var(--n-panel-alt))', borderColor: 'var(--n-stroke-soft)' }} />
            {Array.from({ length: rows }).map((_, i) => (
                <div key={i} className="flex gap-4 p-4 border-b" style={{ borderColor: 'var(--n-stroke-soft)' }}>
                    <Skeleton variant="text" width="40%" />
                    <Skeleton variant="text" width="96px" />
                    <Skeleton variant="text" width="128px" />
                </div>
            ))}
        </div>
    );
}

export function StatsSkeleton({ count = 4 }: { count?: number }) {
    return (
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            <Skeleton variant="stat" count={count} />
        </div>
    );
}

export function CardSkeleton({ count = 3 }: { count?: number }) {
    return (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            <Skeleton variant="card" count={count} />
        </div>
    );
}
