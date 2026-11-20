import { SQLiteStorage } from 'expo-sqlite/kv-store';

// App Store 5.1.2(i): the assistant sends the user's question to a third-party AI provider, so it stays off until the
// person agrees. The agreement is its own row (not part of the strictly validated app-settings row) and is scoped to the
// signed-in company and principal, so a second person on a shared device is asked again. It holds no personal data.
const CONSENT_KEY_PREFIX = 'ai-assist-consent-v1:';
const MAX_ROW_LENGTH = 256;

export type AiConsentScope = Readonly<{ companyId: string; principalId: string }>;

let storage: SQLiteStorage | null | undefined;
function open(): SQLiteStorage | null {
  if (storage === undefined) {
    try { storage = new SQLiteStorage('NerythPreferences'); } catch { storage = null; }
  }
  return storage;
}

const consentKey = (scope: AiConsentScope) => `${CONSENT_KEY_PREFIX}${scope.companyId}:${scope.principalId}`;

export function readAiConsent(scope: AiConsentScope): boolean {
  try {
    const raw = open()?.getItemSync(consentKey(scope));
    if (typeof raw !== 'string' || raw.length > MAX_ROW_LENGTH) return false;
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return false;
    const record = parsed as Record<string, unknown>;
    return Object.keys(record).length === 2
      && record.version === 1
      && typeof record.acceptedAt === 'string'
      && !Number.isNaN(Date.parse(record.acceptedAt));
  } catch { return false; }
}

/** False when the row could not be written: the caller must not treat consent as given. */
export function writeAiConsent(scope: AiConsentScope): boolean {
  try {
    const store = open();
    if (!store) return false;
    store.setItemSync(consentKey(scope), JSON.stringify({ version: 1, acceptedAt: new Date().toISOString() }));
    return true;
  } catch { return false; }
}
