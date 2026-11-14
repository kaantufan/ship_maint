// Only https URLs without embedded credentials may leave the app for the system browser.
export function safeExternalUrl(value: string | undefined): string | null {
  if (!value) return null;
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'https:' && !parsed.username && !parsed.password ? parsed.toString() : null;
  } catch { return null; }
}

// A page of the web app, which is served from the same origin as the mobile API.
export function webAppUrl(origin: string | undefined, path: `/${string}`): string | null {
  const base = safeExternalUrl(origin);
  return base ? safeExternalUrl(new URL(path, base).toString()) : null;
}
