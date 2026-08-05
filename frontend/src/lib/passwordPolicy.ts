export const PASSWORD_MIN_LENGTH = 8;
export const PASSWORD_MAX_LENGTH = 128;

export const PASSWORD_POLICY_PATTERN =
    /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d).{8,128}$/;

export function satisfiesPasswordPolicy(value: unknown): value is string {
    return typeof value === 'string' && PASSWORD_POLICY_PATTERN.test(value);
}
