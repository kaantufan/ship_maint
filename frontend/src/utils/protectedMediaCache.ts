type WorkboxRequestContext = { url: URL };

/** Keep authenticated media and every legacy upload path out of Cache Storage. */
export function isProtectedMediaRequest({ url }: WorkboxRequestContext): boolean {
    return url.pathname === '/uploads'
        || url.pathname.startsWith('/uploads/')
        // Keep the regex literals inside the callback: generateSW serializes the
        // function body but not module-scoped constants into the built worker.
        || /^\/api(?:\/v1)?\/maintenance\/[^/]+\/photos\/[^/]+\/download$/i.test(url.pathname)
        || /^\/api(?:\/v1)?\/manuals\/[^/]+\/download$/i.test(url.pathname)
        // Document downloads are popup navigations, which the navigate-mode
        // NetworkFirst rule would otherwise store in navigation-shell-v2.
        || /^\/api(?:\/v1)?\/documents\/[^/]+(?:\/download)?$/i.test(url.pathname);
}
