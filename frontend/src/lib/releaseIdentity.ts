const RELEASE_SHA = /^[0-9a-f]{40}$/;

/** Commit SHA this bundle was built from (Dockerfile.frontend sets VITE_NERYTH_RELEASE_SHA), or null when unknown. */
export function frontendReleaseSha(value: unknown = import.meta.env.VITE_NERYTH_RELEASE_SHA): string | null {
    return typeof value === 'string' && RELEASE_SHA.test(value) ? value : null;
}
