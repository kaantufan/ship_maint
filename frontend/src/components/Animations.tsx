import { motion, AnimatePresence } from 'framer-motion';
import { useLocation } from 'react-router-dom';

// Maritime easing: cubic-bezier(0.4, 0, 0.2, 1)
const MARITIME_EASE = [0.4, 0, 0.2, 1] as const;

// ============================================
// PAGE TRANSITION WRAPPER
// ============================================

const pageVariants = {
    initial: {
        opacity: 0,
        y: 12,
    },
    animate: {
        opacity: 1,
        y: 0,
        transition: {
            duration: 0.22,
            ease: MARITIME_EASE,
        },
    },
    exit: {
        opacity: 0,
        y: -8,
        transition: {
            duration: 0.18,
            ease: MARITIME_EASE,
        },
    },
};

export function PageTransition({ children }: { children: React.ReactNode }) {
    const location = useLocation();
    return (
        <AnimatePresence mode="wait">
            <motion.div
                key={location.pathname}
                variants={pageVariants}
                initial="initial"
                animate="animate"
                exit="exit"
            >
                {children}
            </motion.div>
        </AnimatePresence>
    );
}

// ============================================
// STAGGER CHILDREN (for lists / grids)
// ============================================

const staggerContainer = {
    animate: {
        transition: {
            staggerChildren: 0.06,
            delayChildren: 0.1,
        },
    },
};

const staggerItem = {
    initial: { opacity: 0, y: 16 },
    animate: {
        opacity: 1,
        y: 0,
        transition: {
            duration: 0.22,
            ease: MARITIME_EASE,
        },
    },
};

export function StaggerContainer({ children, className }: { children: React.ReactNode; className?: string }) {
    return (
        <motion.div
            variants={staggerContainer}
            initial="initial"
            animate="animate"
            className={className}
        >
            {children}
        </motion.div>
    );
}

export function StaggerItem({ children, className }: { children: React.ReactNode; className?: string }) {
    return (
        <motion.div variants={staggerItem} className={className}>
            {children}
        </motion.div>
    );
}

// ============================================
// FADE IN (simple reveal)
// ============================================

export function FadeIn({
    children,
    className,
    delay = 0,
    duration = 0.22,
    direction = 'up',
}: {
    children: React.ReactNode;
    className?: string;
    delay?: number;
    duration?: number;
    direction?: 'up' | 'down' | 'left' | 'right' | 'none';
}) {
    const directionMap = {
        up: { y: 16 },
        down: { y: -16 },
        left: { x: 16 },
        right: { x: -16 },
        none: {},
    };

    return (
        <motion.div
            initial={{ opacity: 0, ...directionMap[direction] }}
            animate={{ opacity: 1, x: 0, y: 0 }}
            transition={{
                duration,
                delay,
                ease: MARITIME_EASE,
            }}
            className={className}
        >
            {children}
        </motion.div>
    );
}

// ============================================
// SCALE IN (for cards on hover etc.)
// ============================================

export function ScaleIn({
    children,
    className,
    delay = 0,
}: {
    children: React.ReactNode;
    className?: string;
    delay?: number;
}) {
    return (
        <motion.div
            initial={{ opacity: 0, scale: 0.95 }}
            animate={{ opacity: 1, scale: 1 }}
            transition={{
                duration: 0.2,
                delay,
                ease: MARITIME_EASE,
            }}
            className={className}
        >
            {children}
        </motion.div>
    );
}

// ============================================
// SKELETON LOADER
// ============================================

export function Skeleton({ className = '' }: { className?: string }) {
    return (
        <div className={`animate-pulse bg-n-border/40 rounded-lg ${className}`} />
    );
}

export function CardSkeleton() {
    return (
        <div className="card p-5 space-y-4">
            <div className="flex items-center gap-3">
                <Skeleton className="w-12 h-12 rounded-lg" />
                <div className="flex-1 space-y-2">
                    <Skeleton className="h-5 w-20" />
                    <Skeleton className="h-3 w-14" />
                </div>
            </div>
        </div>
    );
}

export function ListSkeleton({ rows = 5 }: { rows?: number }) {
    return (
        <div className="card divide-y divide-n-border/50">
            {Array.from({ length: rows }).map((_, i) => (
                <div key={i} className="p-4 flex items-center gap-4">
                    <Skeleton className="w-10 h-10 rounded-full" />
                    <div className="flex-1 space-y-2">
                        <Skeleton className="h-4 w-3/4" />
                        <Skeleton className="h-3 w-1/2" />
                    </div>
                    <Skeleton className="h-6 w-16 rounded-lg" />
                </div>
            ))}
        </div>
    );
}
