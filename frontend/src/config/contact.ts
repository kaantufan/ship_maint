export const SUPPORT_EMAIL = 'support.neryth@gmail.com' as const;

export function createSupportMailto(subject: string): string {
    const normalizedSubject = subject.trim();
    if (normalizedSubject.length === 0) {
        throw new TypeError('Support e-mail subject must not be empty');
    }
    return `mailto:${SUPPORT_EMAIL}?subject=${encodeURIComponent(normalizedSubject)}`;
}
