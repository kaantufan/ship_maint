export const ORGANIZATION_CODE_MIN_LENGTH = 2;
export const ORGANIZATION_CODE_MAX_LENGTH = 50;

const ORGANIZATION_CODE_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,48}[a-z0-9])$/;

export function normalizeOrganizationCode(value: unknown): string {
    return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

export function isValidOrganizationCode(value: unknown): boolean {
    return ORGANIZATION_CODE_PATTERN.test(normalizeOrganizationCode(value));
}

export function parseOrganizationCode(value: unknown): string | null {
    const normalized = normalizeOrganizationCode(value);
    return isValidOrganizationCode(normalized) ? normalized : null;
}
