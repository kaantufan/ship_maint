export const PASSWORD_POLICY_MESSAGE =
    'Password must be 8-72 UTF-8 bytes with uppercase, lowercase, and a number';

export const PASSWORD_MAX_UTF8_BYTES = 72;

export const PASSWORD_POLICY_PATTERN = /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d).{8,128}$/;

export function isBcryptCompatiblePassword(value: unknown): value is string {
    if (typeof value !== 'string' || Buffer.byteLength(value, 'utf8') > PASSWORD_MAX_UTF8_BYTES) {
        return false;
    }
    for (const character of value) {
        const codePoint = character.codePointAt(0)!;
        if (codePoint <= 31 || codePoint === 127) return false;
    }
    return true;
}

export function satisfiesPasswordPolicy(value: unknown): value is string {
    return isBcryptCompatiblePassword(value) && PASSWORD_POLICY_PATTERN.test(value);
}
