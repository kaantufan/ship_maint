/** Browser offline policy for the current release.
 *
 * Reads may use the query/PWA cache. Mutations are never queued locally: a
 * queued payload can outlive its principal, facility assignment, or tenant.
 */
export const ONLINE_REQUIRED = 'ONLINE_REQUIRED' as const;
export const OFFLINE_MOBILE_HANDOFF = 'MOBILE_DEEP_LINK_OR_QR' as const;

export interface OfflineMutationOutcome {
    code: typeof ONLINE_REQUIRED;
    mobileHandoff: typeof OFFLINE_MOBILE_HANDOFF;
}

export class OfflineMutationError extends Error {
    readonly code = ONLINE_REQUIRED;

    constructor() {
        super(ONLINE_REQUIRED);
        this.name = 'OfflineMutationError';
    }
}

/**
 * The shared axios client uses this predicate to keep all state-changing
 * requests behind the same online-only boundary.  Checking the stable code
 * as well as the class keeps the UI contract intact after an error crosses a
 * promise/transport boundary.
 */
export function isOfflineMutationError(error: unknown): boolean {
    const candidate = error as {
        code?: unknown;
        response?: { data?: { error?: unknown; errorCode?: unknown } };
    } | null;
    if (candidate instanceof OfflineMutationError || candidate?.code === ONLINE_REQUIRED) return true;
    const responseError = candidate?.response?.data?.error;
    return candidate?.response?.data?.errorCode === ONLINE_REQUIRED
        || (typeof responseError === 'object' && responseError !== null
            && (responseError as { code?: unknown }).code === ONLINE_REQUIRED);
}

/**
 * Converts the stable policy error into a translated message without
 * rewriting server errors.  Forms can use this for toast/error-summary UI;
 * non-policy errors are deliberately returned to their existing handlers.
 */
export function offlineMutationMessage(
    error: unknown,
    translate: (key: string, defaultValue: string) => string,
): string | null {
    return isOfflineMutationError(error)
        ? translate('offline.onlineRequired', 'An internet connection is required to make changes.')
        : null;
}

/**
 * Stable guidance for forms that want to offer a native mobile handoff (deep
 * link or QR) without pretending that the browser queued a mutation.
 */
export function offlineMutationOutcome(error: unknown): OfflineMutationOutcome | null {
    return isOfflineMutationError(error)
        ? { code: ONLINE_REQUIRED, mobileHandoff: OFFLINE_MOBILE_HANDOFF }
        : null;
}

export function assertOnlineForMutation(isOnline: boolean): void {
    if (!isOnline) throw new OfflineMutationError();
}

export function isMutationAllowed(isOnline: boolean): boolean {
    return isOnline;
}
