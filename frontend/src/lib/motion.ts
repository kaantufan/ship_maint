import { useEffect, useState } from 'react';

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
