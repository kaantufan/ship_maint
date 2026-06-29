import * as React from 'react';
import { motion, PanInfo, useMotionValue, useTransform } from 'framer-motion';
import { cn } from '../../lib/utils';

/**
 * Neryth 4.0 Swipeable Component
 * Touch gestures for swipe actions (like iOS mail)
 */

export interface SwipeableProps {
    children: React.ReactNode;
    onSwipeLeft?: () => void;
    onSwipeRight?: () => void;
    leftAction?: {
        icon: React.ReactNode;
        label: string;
        color?: string;
        onTrigger: () => void;
    };
    rightAction?: {
        icon: React.ReactNode;
        label: string;
        color?: string;
        onTrigger: () => void;
    };
    threshold?: number;
    className?: string;
}

export function Swipeable({
    children,
    onSwipeLeft,
    onSwipeRight,
    leftAction,
    rightAction,
    threshold = 100,
    className,
}: SwipeableProps) {
    const x = useMotionValue(0);
    const contentRef = React.useRef<HTMLDivElement>(null);

    const handleDragEnd = (_: MouseEvent | TouchEvent | PointerEvent, info: PanInfo) => {
        const offset = info.offset.x;
        const velocity = info.velocity.x;

        // Determine swipe direction and velocity
        if (offset < -threshold || velocity < -500) {
            if (rightAction) {
                x.set(-threshold);
            } else {
                onSwipeLeft?.();
            }
        } else if (offset > threshold || velocity > 500) {
            if (leftAction) {
                x.set(threshold);
            } else {
                onSwipeRight?.();
            }
        } else {
            // Snap back
            x.set(0);
        }
    };

    const handleActionClick = (side: 'left' | 'right') => {
        if (side === 'left' && leftAction) {
            leftAction.onTrigger();
        } else if (side === 'right' && rightAction) {
            rightAction.onTrigger();
        }
        x.set(0);
    };

    return (
        <div className={cn('relative overflow-hidden', className)}>
            {/* Left action background */}
            {leftAction && (
                <div
                    className={cn(
                        'absolute inset-y-0 left-0 flex items-center justify-start pl-4',
                        'text-white font-medium',
                        'transition-colors'
                    )}
                    style={{ backgroundColor: leftAction.color || 'rgb(var(--n-ok))' }}
                >
                    <button
                        onClick={() => handleActionClick('left')}
                        className="flex items-center gap-2"
                    >
                        {leftAction.icon}
                        <span className="text-sm">{leftAction.label}</span>
                    </button>
                </div>
            )}

            {/* Right action background */}
            {rightAction && (
                <div
                    className={cn(
                        'absolute inset-y-0 right-0 flex items-center justify-end pr-4',
                        'text-white font-medium',
                        'transition-colors'
                    )}
                    style={{ backgroundColor: rightAction.color || 'rgb(var(--n-crit))' }}
                >
                    <button
                        onClick={() => handleActionClick('right')}
                        className="flex items-center gap-2"
                    >
                        <span className="text-sm">{rightAction.label}</span>
                        {rightAction.icon}
                    </button>
                </div>
            )}

            {/* Swipeable content */}
            <motion.div
                ref={contentRef}
                style={{ x }}
                drag="x"
                dragConstraints={{ left: rightAction ? -threshold : 0, right: leftAction ? threshold : 0 }}
                dragElastic={0.1}
                onDragEnd={handleDragEnd}
                className="relative bg-[rgb(var(--n-panel))] touch-pan-y"
            >
                {children}
            </motion.div>
        </div>
    );
}

// Swipeable list item with delete/edit actions
export interface SwipeableListItemProps {
    children: React.ReactNode;
    onDelete?: () => void;
    onEdit?: () => void;
    deleteLabel?: string;
    editLabel?: string;
    className?: string;
}

export function SwipeableListItem({
    children,
    onDelete,
    onEdit,
    deleteLabel = 'Delete',
    editLabel = 'Edit',
    className,
}: SwipeableListItemProps) {
    return (
        <Swipeable
            leftAction={
                onEdit
                    ? {
                          icon: (
                              <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                                  <path
                                      strokeLinecap="round"
                                      strokeLinejoin="round"
                                      strokeWidth={2}
                                      d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z"
                                  />
                              </svg>
                          ),
                          label: editLabel,
                          color: 'rgb(var(--n-accent))',
                          onTrigger: onEdit,
                      }
                    : undefined
            }
            rightAction={
                onDelete
                    ? {
                          icon: (
                              <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                                  <path
                                      strokeLinecap="round"
                                      strokeLinejoin="round"
                                      strokeWidth={2}
                                      d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16"
                                  />
                              </svg>
                          ),
                          label: deleteLabel,
                          color: 'rgb(var(--n-crit))',
                          onTrigger: onDelete,
                      }
                    : undefined
            }
            className={className}
        >
            {children}
        </Swipeable>
    );
}

// Pull to refresh component
export interface PullToRefreshProps {
    children: React.ReactNode;
    onRefresh: () => Promise<void>;
    pullDistance?: number;
    className?: string;
}

export function PullToRefresh({
    children,
    onRefresh,
    pullDistance = 80,
    className,
}: PullToRefreshProps) {
    const [isRefreshing, setIsRefreshing] = React.useState(false);
    const [pullProgress, setPullProgress] = React.useState(0);
    const y = useMotionValue(0);
    const containerRef = React.useRef<HTMLDivElement>(null);

    const handleDrag = (_: MouseEvent | TouchEvent | PointerEvent, info: PanInfo) => {
        if (containerRef.current?.scrollTop === 0 && info.offset.y > 0) {
            const progress = Math.min(info.offset.y / pullDistance, 1);
            setPullProgress(progress);
        }
    };

    const handleDragEnd = async () => {
        if (pullProgress >= 1 && !isRefreshing) {
            setIsRefreshing(true);
            await onRefresh();
            setIsRefreshing(false);
            setPullProgress(0);
            y.set(0);
        } else {
            setPullProgress(0);
            y.set(0);
        }
    };

    const rotate = useTransform(y, [0, pullDistance], [0, 360]);

    return (
        <div ref={containerRef} className={cn('relative overflow-hidden', className)}>
            {/* Refresh indicator */}
            <motion.div
                className={cn(
                    'absolute top-0 left-0 right-0 flex items-center justify-center',
                    'transition-opacity'
                )}
                style={{
                    opacity: pullProgress,
                    height: y.get(),
                }}
            >
                <motion.div style={{ rotate }}>
                    <svg
                        className="w-6 h-6 text-[rgb(var(--n-accent))]"
                        fill="none"
                        viewBox="0 0 24 24"
                        stroke="currentColor"
                    >
                        <path
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            strokeWidth={2}
                            d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15"
                        />
                    </svg>
                </motion.div>
            </motion.div>

            {/* Content */}
            <motion.div
                style={{ y }}
                drag="y"
                dragConstraints={{ top: 0, bottom: pullDistance }}
                dragElastic={0.2}
                onDrag={handleDrag}
                onDragEnd={handleDragEnd}
                className="touch-pan-y"
            >
                {children}
            </motion.div>
        </div>
    );
}
