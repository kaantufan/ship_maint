export type CutoverWriteMode = 'blocked' | 'enabled';

export function resolveCutoverWriteMode(
    nodeEnv: string | undefined = process.env.NODE_ENV,
    rawMode: string | undefined = process.env.CUTOVER_WRITE_MODE,
): CutoverWriteMode {
    if (rawMode === undefined || rawMode === '') {
        return nodeEnv === 'production' ? 'blocked' : 'enabled';
    }
    if (rawMode !== 'blocked' && rawMode !== 'enabled') {
        throw new Error('CUTOVER_WRITE_MODE must be exactly blocked or enabled');
    }
    return rawMode;
}

export function isCutoverWriteBlocked(
    nodeEnv: string | undefined = process.env.NODE_ENV,
    rawMode: string | undefined = process.env.CUTOVER_WRITE_MODE,
): boolean {
    return resolveCutoverWriteMode(nodeEnv, rawMode) === 'blocked';
}

export function resolveCutoverControlPlaneCommissioning(
    rawValue: string | undefined = process.env.CUTOVER_CONTROL_PLANE_COMMISSIONING,
): boolean {
    if (rawValue === undefined || rawValue === '' || rawValue === 'false') return false;
    if (rawValue === 'true') return true;
    throw new Error('CUTOVER_CONTROL_PLANE_COMMISSIONING must be exactly true or false');
}
