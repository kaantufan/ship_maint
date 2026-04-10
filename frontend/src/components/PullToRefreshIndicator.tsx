/**
 * PullToRefreshIndicator — Visual indicator for the pull-to-refresh gesture.
 * Shows a spinner/progress arc during pull and refresh.
 */
import { motion } from 'framer-motion';
import { ArrowsClockwise as RefreshCw } from '@phosphor-icons/react';

interface PullToRefreshIndicatorProps {
    pullProgress: number;  // 0-1
    isRefreshing: boolean;
    isPulling: boolean;
    pullDistance: number;
}

export default function PullToRefreshIndicator({
    pullProgress,
    isRefreshing,
    isPulling,
    pullDistance,
}: PullToRefreshIndicatorProps) {
    if (!isPulling && !isRefreshing) return null;

    return (
        <motion.div
            className="flex items-center justify-center py-2 pointer-events-none"
            style={{ height: pullDistance }}
            animate={{ opacity: pullProgress > 0.1 ? 1 : 0 }}
        >
            <motion.div
                className={`w-8 h-8 rounded-full flex items-center justify-center
                    ${pullProgress >= 1 || isRefreshing
                        ? 'bg-n-accent/10'
                        : 'bg-n-panel-alt'
                    }`}
                animate={{
                    scale: isRefreshing ? 1 : 0.6 + pullProgress * 0.4,
                    rotate: isRefreshing ? 360 : pullProgress * 180,
                }}
                transition={isRefreshing ? { rotate: { repeat: Infinity, duration: 1, ease: 'linear' } } : {}}
            >
                <RefreshCw
                    className={`w-4 h-4 transition-colors duration-200
                        ${pullProgress >= 1 || isRefreshing
                            ? 'text-n-accent'
                            : 'text-n-muted'
                        }`}
                />
            </motion.div>
        </motion.div>
    );
}
