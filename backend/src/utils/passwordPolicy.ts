export const PASSWORD_POLICY_MESSAGE =
    'Password must be at least 8 characters with uppercase, lowercase, and a number';

export const PASSWORD_POLICY_PATTERN = /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d).{8,}$/;

export function satisfiesPasswordPolicy(value: unknown): value is string {
    return typeof value === 'string' && PASSWORD_POLICY_PATTERN.test(value);
}
