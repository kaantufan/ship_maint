/**
 * HTML escape utility — used in email templates to prevent XSS via user-controlled
 * fields like name, deviceDesc, companyName, password (passwords contain special chars).
 *
 * Closes 6 May audit P0-5.
 */
export function escapeHtml(input: unknown): string {
    if (input === null || input === undefined) return '';
    const s = String(input);
    return s
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#x27;')
        .replace(/\//g, '&#x2F;');
}

/** Alias for readability inside template literals */
export const e = escapeHtml;
