import { useMemo } from 'react';
import { useAuthStore, DEFAULT_TERMINOLOGY, type Terminology } from '../store/authStore';

/**
 * Returns resolved terminology with defaults.
 * Usage: const t = useTerminology();
 *        <h1>{t.facilities}</h1>
 */
export function useTerminology(): Terminology {
    const user = useAuthStore((s) => s.user);
    return useMemo<Terminology>(() => ({
        ...DEFAULT_TERMINOLOGY,
        ...(user?.terminology || {}),
    }), [user?.terminology]);
}
