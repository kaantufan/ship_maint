type WorkboxRequestContext = { url: URL };

/** Keep authenticated media and every legacy upload path out of Cache Storage. */
export function isProtectedMediaRequest({ url }: WorkboxRequestContext): boolean {
    return url.pathname === '/uploads'
        || url.pathname.startsWith('/uploads/')
        // Keep the regex literals inside the callback so the matcher remains
        // self-contained when the service-worker bundle is optimized.
        || /^\/api(?:\/v1)?\/maintenance\/[^/]+\/photos\/[^/]+\/download$/i.test(url.pathname)
        || /^\/api(?:\/v1)?\/manuals\/[^/]+\/download$/i.test(url.pathname);
}
