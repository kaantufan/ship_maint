const PUBLIC_STORAGE_CATEGORIES = new Set(['branding']);

export function isProtectedStorageCategory(category: string): boolean {
    // New/unknown categories are private by default. Public exposure must be an
    // explicit product decision recorded in this allowlist.
    return !PUBLIC_STORAGE_CATEGORIES.has(category);
}

/** Storage keys use `<tenantId>/<category>/<filename>`. Fail open only for
 * categories intentionally treated as public (for example branding assets). */
export function isProtectedStorageKey(key: string): boolean {
    const [, category] = key.split('/');
    return typeof category !== 'string' || isProtectedStorageCategory(category);
}
