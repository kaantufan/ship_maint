// Only https URLs without embedded credentials may leave the app for the system browser.
export function safeExternalUrl(value: string | undefined): string | null {
  if (!value) return null;
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'https:' && !parsed.username && !parsed.password ? parsed.toString() : null;
  } catch { return null; }
}

// The legal documents open as chrome-less copies on the public site: the same text without
// site navigation, product or pricing links. Only Turkish and English exist; other languages read English.
const LEGAL_ORIGIN = 'https://neryth.com';
const LEGAL_PATHS = {
  privacy: { en: '/en/legal/app/privacy/', tr: '/tr/legal/app/gizlilik/' },
  accountDeletion: { en: '/en/legal/app/account-deletion/', tr: '/tr/legal/app/hesap-silme/' },
} as const;

export type LegalDocument = keyof typeof LEGAL_PATHS;

// EXPO_PUBLIC_NERYTH_PRIVACY_URL overrides the privacy default; a value that is not a safe https URL
// removes the link instead of falling back, so a bad build setting never opens an unintended page.
export function legalDocumentUrl(document: LegalDocument, languageTag: string | undefined): string | null {
  const override = document === 'privacy' ? process.env.EXPO_PUBLIC_NERYTH_PRIVACY_URL : undefined;
  if (override) return safeExternalUrl(override);
  const language = languageTag?.split('-')[0]?.toLowerCase() === 'tr' ? 'tr' : 'en';
  return safeExternalUrl(new URL(LEGAL_PATHS[document][language], LEGAL_ORIGIN).toString());
}

// A page of the web app, which is served from the same origin as the mobile API.
export function webAppUrl(origin: string | undefined, path: `/${string}`): string | null {
  const base = safeExternalUrl(origin);
  return base ? safeExternalUrl(new URL(path, base).toString()) : null;
}
