import { useEffect, useState } from 'react';
import type { TargetAndTransition } from 'framer-motion';

/**
 * Framer Motion twins of the CSS motion tokens in index.css (--press, --quick, --small-move,
 * --enter, --leave, --seat, --ease). One place for durations and curves; components pass
 * these instead of writing numbers. Only transform and opacity are animated with them.
 */
export const SEAT_EASE = [0.22, 0.72, 0.24, 1] as const;
export const STANDARD_EASE = [0.4, 0, 0.2, 1] as const;

/** Selection, local state: one firm move that ends level. */
export const seat = { type: 'tween', duration: 0.2, ease: SEAT_EASE } as const;
/** Hover, fades, returns. */
export const standard = { type: 'tween', duration: 0.14, ease: STANDARD_EASE } as const;
/** Reduced motion: no interpolation. */
export const instant = { duration: 0 } as const;
/** Reduced motion: the longest a cross-fade may take. */
export const reducedFade = { type: 'tween', duration: 0.1, ease: STANDARD_EASE } as const;

/** Scrim behind a surface: 200 ms standard in, leaves with the surface. */
export const scrimIn = { type: 'tween', duration: 0.2, ease: STANDARD_EASE } as const;
/** Scale a surface grows from (and returns to) while it travels to or from its trigger. */
export const SURFACE_SCALE = 0.94;
/** Menus, selects, popovers, tooltips start a little closer to full size. */
export const MENU_SCALE = 0.96;
export const MENU_EXIT_SCALE = 0.97;

/** Surface that opens from its trigger: Seat in, standard out about 30% faster. */
export const surfaceIn = { type: 'tween', duration: 0.26, ease: SEAT_EASE } as const;
export const surfaceOut = { type: 'tween', duration: 0.18, ease: STANDARD_EASE } as const;
/** Menus, selects, popovers: Seat in 160 ms, out 110 ms. */
export const menuIn = { type: 'tween', duration: 0.16, ease: SEAT_EASE } as const;
export const menuOut = { type: 'tween', duration: 0.11, ease: STANDARD_EASE } as const;

const REDUCED_QUERY = '(prefers-reduced-motion: reduce)';

/** True while the user asks for less motion. Components then use `instant` (or `reducedFade`) and skip transforms. */
export function useReducedMotion(): boolean {
    const [reduce, setReduce] = useState(
        () => typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia(REDUCED_QUERY).matches === true,
    );
    useEffect(() => {
        if (typeof window.matchMedia !== 'function') return undefined;
        const query = window.matchMedia(REDUCED_QUERY);
        if (!query || typeof query.addEventListener !== 'function') return undefined;
        const onChange = () => setReduce(query.matches === true);
        onChange();
        query.addEventListener('change', onChange);
        return () => query.removeEventListener('change', onChange);
    }, []);
    return reduce;
}

/** Last element the user pressed; Safari does not focus a button on click. */
let lastPressed: Element | null = null;
if (typeof document !== 'undefined') {
    document.addEventListener('pointerdown', (event) => { lastPressed = event.target instanceof Element ? event.target : null; }, true);
}

/**
 * Centre of the element that opened a surface (the focused element, else the last one pressed),
 * in viewport px, or null when there is none. Call it before focus moves into the surface.
 */
export function getTriggerPoint(): { x: number; y: number } | null {
    const active = document.activeElement;
    const source = active && active !== document.body && active.isConnected ? active : lastPressed;
    if (!source || !source.isConnected) return null;
    const rect = source.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) return null;
    return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
}

/** CSS transform-origin that points a surface's box at a viewport point (centre when there is none). */
export function originFor(box: DOMRect, point: { x: number; y: number } | null): string {
    if (!point) return 'center';
    return `${Math.round(point.x - box.left)}px ${Math.round(point.y - box.top)}px`;
}

/** Framer props for a menu-like surface that grows from `origin` (a CSS transform-origin such as 'top right'). */
export function menuMotion(reduce: boolean, origin: string): {
    initial: TargetAndTransition; animate: TargetAndTransition; exit: TargetAndTransition; style?: { transformOrigin: string };
} {
    if (reduce) {
        return {
            initial: { opacity: 0 },
            animate: { opacity: 1, transition: reducedFade },
            exit: { opacity: 0, transition: reducedFade },
        };
    }
    return {
        initial: { opacity: 0, scale: MENU_SCALE },
        animate: { opacity: 1, scale: 1, transition: menuIn },
        exit: { opacity: 0, scale: MENU_EXIT_SCALE, transition: menuOut },
        style: { transformOrigin: origin },
    };
}

/**
 * Keeps a conditionally rendered surface mounted for `ms` after `open` turns false so its exit
 * animation can play (the CSS `.menu-surface[data-closing]` rule). Closing is never awaited by the
 * caller: `open` is already false, listeners and focus handling are unchanged. With reduced motion it unmounts at once.
 */
export function useExitPresence(open: boolean, ms = 110): { mounted: boolean; closing: boolean } {
    const reduce = useReducedMotion();
    const [mounted, setMounted] = useState(open);
    useEffect(() => {
        if (open) { setMounted(true); return undefined; }
        if (reduce || ms <= 0) { setMounted(false); return undefined; }
        const timer = setTimeout(() => setMounted(false), ms);
        return () => clearTimeout(timer);
    }, [open, reduce, ms]);
    return { mounted: open || (mounted && !reduce), closing: !open && mounted && !reduce };
}
