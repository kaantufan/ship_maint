const mockGetItemSync = jest.fn((_key: string): string | null => null);
const mockSetItemSync = jest.fn((_key: string, _value: string): void => undefined);
const mockSQLiteStorage = jest.fn(() => ({ getItemSync: mockGetItemSync, setItemSync: mockSetItemSync }));

jest.mock('expo-sqlite/kv-store', () => ({ SQLiteStorage: mockSQLiteStorage }));

type AiConsentModule = typeof import('@/store/aiConsent');

function load(): AiConsentModule {
  let loaded: AiConsentModule | undefined;
  jest.isolateModules(() => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    loaded = require('@/store/aiConsent') as AiConsentModule;
  });
  if (!loaded) throw new Error('module did not load');
  return loaded;
}

const ALICE = { companyId: '11111111-1111-4111-8111-111111111111', principalId: '22222222-2222-4222-8222-222222222222' };
const BOB = { companyId: ALICE.companyId, principalId: '33333333-3333-4333-8333-333333333333' };

beforeEach(() => {
  mockGetItemSync.mockReset().mockReturnValue(null);
  mockSetItemSync.mockReset();
  mockSQLiteStorage.mockClear();
});

test('consent is stored in its own row of the preferences database, per company and principal', () => {
  const store = new Map<string, string>();
  mockGetItemSync.mockImplementation((key) => store.get(key) ?? null);
  mockSetItemSync.mockImplementation((key, value) => { store.set(key, value); });
  const consent = load();
  expect(consent.readAiConsent(ALICE)).toBe(false);
  expect(consent.writeAiConsent(ALICE)).toBe(true);
  expect(mockSQLiteStorage).toHaveBeenCalledWith('NerythPreferences');
  expect([...store.keys()]).toEqual([`ai-assist-consent-v1:${ALICE.companyId}:${ALICE.principalId}`]);
  expect(JSON.parse([...store.values()][0]!)).toEqual({ version: 1, acceptedAt: expect.any(String) });
  expect(consent.readAiConsent(ALICE)).toBe(true);
  expect(consent.readAiConsent(BOB)).toBe(false);
});

test('a failed write reports false and does not count as consent', () => {
  mockSetItemSync.mockImplementation(() => { throw new Error('disk full'); });
  const consent = load();
  expect(consent.writeAiConsent(ALICE)).toBe(false);
  expect(consent.readAiConsent(ALICE)).toBe(false);
});

test('unavailable storage, throwing reads and malformed rows all read as no consent', () => {
  mockSQLiteStorage.mockImplementationOnce(() => { throw new Error('no database'); });
  const unavailable = load();
  expect(unavailable.readAiConsent(ALICE)).toBe(false);
  expect(unavailable.writeAiConsent(ALICE)).toBe(false);

  const consent = load();
  mockGetItemSync.mockImplementation(() => { throw new Error('read failed'); });
  expect(consent.readAiConsent(ALICE)).toBe(false);
  for (const raw of ['', 'not json', '[]', '{"version":1}', '{"version":2,"acceptedAt":"2026-11-20T00:00:00.000Z"}',
    '{"version":1,"acceptedAt":"yesterday"}', '{"version":1,"acceptedAt":"2026-11-20T00:00:00.000Z","extra":1}']) {
    mockGetItemSync.mockReset().mockReturnValue(raw);
    expect(consent.readAiConsent(ALICE)).toBe(false);
  }
});
