export interface RuntimeFeatures {
    ai: boolean;
}

function exactBoolean(
    name: string,
    value: string | undefined,
    defaultValue: boolean,
): boolean {
    if (value === undefined) return defaultValue;
    if (value === 'true') return true;
    if (value === 'false') return false;
    throw new Error(`${name} must be exactly true or false`);
}

export function resolveRuntimeFeatures(
    environment: { VITE_AI_ENABLED?: string },
): RuntimeFeatures {
    return Object.freeze({
        ai: exactBoolean('VITE_AI_ENABLED', environment.VITE_AI_ENABLED, true),
    });
}

export const runtimeFeatures = resolveRuntimeFeatures({
    VITE_AI_ENABLED: import.meta.env.VITE_AI_ENABLED,
});
