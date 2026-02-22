/**
 * useScrollDirection — Detects scroll direction for auto-hiding bottom nav.
 * Returns 'up' or 'down'. Bottom nav hides on scroll down, shows on scroll up.
 *
 * Usage:
 *   const scrollDirection = useScrollDirection({ threshold: 10 });
 *   if (scrollDirection === 'down') // hide bottom nav
 */
import { useState, useEffect, useRef } from 'react';

type ScrollDirection = 'up' | 'down' | null;

interface UseScrollDirectionOptions {
    /** Minimum scroll delta before direction change fires (default: 10) */
    threshold?: number;
    /** Element to track scroll on (default: window) */
    target?: HTMLElement | null;
}

export function useScrollDirection(options: UseScrollDirectionOptions = {}): ScrollDirection {
    const { threshold = 10, target } = options;
    const [direction, setDirection] = useState<ScrollDirection>(null);
    const lastScrollY = useRef(0);
    const ticking = useRef(false);

    useEffect(() => {
        const el = target || window;

        const getScrollY = () => {
            if (target) return target.scrollTop;
            return window.scrollY;
        };

        lastScrollY.current = getScrollY();

        const handleScroll = () => {
            if (ticking.current) return;

            ticking.current = true;
            requestAnimationFrame(() => {
                const currentY = getScrollY();
                const diff = currentY - lastScrollY.current;

                if (Math.abs(diff) >= threshold) {
                    setDirection(diff > 0 ? 'down' : 'up');
                    lastScrollY.current = currentY;
                }

                ticking.current = false;
            });
        };

        el.addEventListener('scroll', handleScroll, { passive: true });
        return () => el.removeEventListener('scroll', handleScroll);
    }, [threshold, target]);

    return direction;
}
