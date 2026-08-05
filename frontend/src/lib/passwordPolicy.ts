export const PASSWORD_MIN_LENGTH = 8;
export const PASSWORD_MAX_UTF8_BYTES = 72;

export const PASSWORD_POLICY_PATTERN =
    /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d).{8,128}$/;

export function satisfiesPasswordPolicy(value: unknown): value is string {
    if (typeof value !== 'string' || new TextEncoder().encode(value).length > PASSWORD_MAX_UTF8_BYTES) {
        return false;
    }
    for (const character of value) {
        const codePoint = character.codePointAt(0)!;
        if (codePoint <= 31 || codePoint === 127) return false;
    }
    return PASSWORD_POLICY_PATTERN.test(value);
}
