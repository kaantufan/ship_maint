/**
 * usePullToRefresh — Pull-to-refresh gesture handler for mobile PWA.
 * Works by detecting touch gestures at the top of a scrollable container.
 *
 * Usage:
 *   const { pullRef, isPulling, pullProgress } = usePullToRefresh({
 *     onRefresh: async () => { await refetch(); },
 *   });
 *   <div ref={pullRef}>...</div>
 */
import { useState, useCallback, useRef, useEffect } from 'react';

interface UsePullToRefreshOptions {
    /** Called when pull threshold is reached and released */
    onRefresh: () => Promise<void>;
    /** Pull distance threshold in px (default: 80) */
    threshold?: number;
    /** Maximum pull distance in px (default: 120) */
    maxPull?: number;
    /** Disable the feature */
    disabled?: boolean;
}

interface PullToRefreshState {
    pullRef: React.RefCallback<HTMLElement>;
    isPulling: boolean;
    isRefreshing: boolean;
    pullDistance: number;
    pullProgress: number; // 0-1
}

export function usePullToRefresh(options: UsePullToRefreshOptions): PullToRefreshState {
    const { onRefresh, threshold = 80, maxPull = 120, disabled = false } = options;

    const [isPulling, setIsPulling] = useState(false);
    const [isRefreshing, setIsRefreshing] = useState(false);
    const [pullDistance, setPullDistance] = useState(0);

    const startYRef = useRef(0);
    const currentYRef = useRef(0);
    const elementRef = useRef<HTMLElement | null>(null);
    const pullingRef = useRef(false);

    const handleTouchStart = useCallback(
        (e: TouchEvent) => {
            if (disabled || isRefreshing) return;

            const el = elementRef.current;
            if (!el) return;

            // Only activate if scrolled to top
            if (el.scrollTop > 5) return;

            startYRef.current = e.touches[0].clientY;
            currentYRef.current = startYRef.current;
        },
        [disabled, isRefreshing]
    );

    const handleTouchMove = useCallback(
        (e: TouchEvent) => {
            if (disabled || isRefreshing) return;
            if (startYRef.current === 0) return;

            const el = elementRef.current;
            if (!el || el.scrollTop > 5) {
                startYRef.current = 0;
                return;
            }

            currentYRef.current = e.touches[0].clientY;
            const diff = currentYRef.current - startYRef.current;

            if (diff > 10) {
                // Apply resistance curve (diminishing returns as you pull further)
                const resistance = 0.4;
                const distance = Math.min(diff * resistance, maxPull);

                pullingRef.current = true;
                setIsPulling(true);
                setPullDistance(distance);

                // Prevent native scroll while pulling
                if (distance > 5) {
                    e.preventDefault();
                }
            }
        },
        [disabled, isRefreshing, maxPull]
    );

    const handleTouchEnd = useCallback(async () => {
        if (!pullingRef.current) {
            startYRef.current = 0;
            return;
        }

        const distance = (currentYRef.current - startYRef.current) * 0.4;

        if (distance >= threshold && !isRefreshing) {
            setIsRefreshing(true);
            setPullDistance(threshold * 0.5); // Shrink to spinner position
            try {
                await onRefresh();
            } catch (err) {
                console.error('[PullToRefresh] Refresh failed:', err);
            }
            setIsRefreshing(false);
        }

        // Reset
        setIsPulling(false);
        setPullDistance(0);
        pullingRef.current = false;
        startYRef.current = 0;
    }, [threshold, isRefreshing, onRefresh]);

    // Attach/detach touch events
    useEffect(() => {
        const el = elementRef.current;
        if (!el || disabled) return;

        el.addEventListener('touchstart', handleTouchStart, { passive: true });
        el.addEventListener('touchmove', handleTouchMove, { passive: false });
        el.addEventListener('touchend', handleTouchEnd, { passive: true });

        return () => {
            el.removeEventListener('touchstart', handleTouchStart);
            el.removeEventListener('touchmove', handleTouchMove);
            el.removeEventListener('touchend', handleTouchEnd);
        };
    }, [handleTouchStart, handleTouchMove, handleTouchEnd, disabled]);

    const pullRef = useCallback((node: HTMLElement | null) => {
        elementRef.current = node;
    }, []);

    return {
        pullRef,
        isPulling,
        isRefreshing,
        pullDistance,
        pullProgress: Math.min(pullDistance / threshold, 1),
    };
}
