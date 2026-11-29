import { PrismaClient } from '@prisma/client';

/**
 * Generate a username from a person's name.
 * Format: firstname.lastname (e.g., "mehmet.yilmaz")
 * Handles Turkish characters by transliterating them.
 * Adds numeric suffix on collision (e.g., "mehmet.yilmaz2").
 */

const TR_CHAR_MAP: Record<string, string> = {
    'ç': 'c', 'Ç': 'C',
    'ğ': 'g', 'Ğ': 'G',
    'ı': 'i', 'İ': 'I',
    'ö': 'o', 'Ö': 'O',
    'ş': 's', 'Ş': 'S',
    'ü': 'u', 'Ü': 'U',
};

function transliterate(str: string): string {
    return str.replace(/[çÇğĞıİöÖşŞüÜ]/g, (match) => TR_CHAR_MAP[match] || match);
}

function slugify(name: string): string {
    return transliterate(name)
        .toLowerCase()
        .replace(/[^a-z0-9\s.-]/g, '') // Remove special chars
        .trim()
        .replace(/\s+/g, '.'); // Replace spaces with dots
}

/**
 * Generate a unique username for a user within a company.
 * @param name Full name of the user (e.g., "Mehmet Yılmaz")
 * @param companyId Company scope for uniqueness check
 * @param db Prisma client that sees soft-deleted users (the base client; the lookup's compound
 *           key carries companyId). A tenant client hides them although the unique index does not.
 * @returns A unique username like "mehmet.yilmaz" or "mehmet.yilmaz2"
 */
export async function generateUsername(
    name: string,
    companyId: string,
    db: PrismaClient | any
): Promise<string> {
    const base = slugify(name);
    if (!base) {
        // Fallback for names that fully transliterate to nothing
        return `user.${Date.now().toString(36)}`;
    }

    // Check if base username is available
    const existing = await db.user.findUnique({
        where: { username_companyId: { username: base, companyId } },
        select: { id: true },
    });

    if (!existing) return base;

    // Try with numeric suffixes
    for (let i = 2; i <= 100; i++) {
        const candidate = `${base}${i}`;
        const exists = await db.user.findUnique({
            where: { username_companyId: { username: candidate, companyId } },
            select: { id: true },
        });
        if (!exists) return candidate;
    }

    // Extremely unlikely fallback
    return `${base}.${Date.now().toString(36)}`;
}

/**
 * Generate a username from an email address.
 * Format: firstname.lastname@subdomain.domain.com → firstname.lastname or firstname.lastname.subdomain
 * Handles Turkish characters by transliterating them.
 * Adds numeric suffix on collision.
 * @param email Email address (e.g., "mehmet.yilmaz@subdomain.company.com")
 * @param companyId Company scope for uniqueness check
 * @param db Prisma client instance
 * @param includeSubdomain Whether to include subdomain in username (default: false)
 * @returns A unique username
 */
export async function generateUsernameFromEmail(
    email: string,
    companyId: string,
    db: PrismaClient | any,
    includeSubdomain: boolean = false
): Promise<string> {
    // Parse email: localPart@domain
    const [localPart, domain] = email.split('@');
    if (!localPart || !domain) {
        return `user.${Date.now().toString(36)}`;
    }

    // Clean the local part (already in firstname.lastname format)
    let base = slugify(localPart);
    if (!base) {
        return `user.${Date.now().toString(36)}`;
    }

    // If includeSubdomain and domain has multiple parts, add subdomain
    if (includeSubdomain) {
        const domainParts = domain.toLowerCase().split('.');
        if (domainParts.length > 2) {
            // Has subdomain (e.g., subdomain.company.com)
            const subdomain = domainParts[0];
            base = `${base}.${subdomain}`;
        }
    }

    // Check if base username is available
    const existing = await db.user.findUnique({
        where: { username_companyId: { username: base, companyId } },
        select: { id: true },
    });

    if (!existing) return base;

    // Try with numeric suffixes
    for (let i = 2; i <= 100; i++) {
        const candidate = `${base}${i}`;
        const exists = await db.user.findUnique({
            where: { username_companyId: { username: candidate, companyId } },
            select: { id: true },
        });
        if (!exists) return candidate;
    }

    // Extremely unlikely fallback
    return `${base}.${Date.now().toString(36)}`;
}

/**
 * Parse an email to extract firstname and lastname.
 * Expected format: firstname.lastname@domain or firstname.lastname@subdomain.domain
 * @returns Object with firstname and lastname, or null if format doesn't match
 */
export function parseNameFromEmail(email: string): { firstname: string; lastname: string } | null {
    const localPart = email.split('@')[0];
    if (!localPart) return null;

    // Split by dot to get firstname and lastname
    const parts = localPart.split('.');
    if (parts.length < 2) return null;

    const firstname = parts[0];
    const lastname = parts.slice(1).join('.'); // Handle cases like "john.doe.smith"

    if (!firstname || !lastname) return null;

    return {
        firstname: firstname.charAt(0).toUpperCase() + firstname.slice(1).toLowerCase(),
        lastname: lastname.charAt(0).toUpperCase() + lastname.slice(1).toLowerCase()
    };
}

/**
 * Validate a manually provided username.
 * Rules: lowercase alphanumeric, dots, hyphens. 3-30 chars.
 */
export function validateUsername(username: string): { valid: boolean; error?: string } {
    if (username.length < 3) return { valid: false, error: 'Username must be at least 3 characters' };
    if (username.length > 30) return { valid: false, error: 'Username must be at most 30 characters' };
    if (!/^[a-z0-9][a-z0-9._-]*[a-z0-9]$/.test(username)) {
        return { valid: false, error: 'Username must start and end with a letter/number and contain only lowercase letters, numbers, dots, hyphens' };
    }
    if (/\.\.|-\.|\.-|--/.test(username)) {
        return { valid: false, error: 'Username cannot have consecutive dots or hyphens' };
    }
    return { valid: true };
}
