const mockGetItemSync = jest.fn((_key: string): string | null => null);
const mockSetItemSync = jest.fn((_key: string, _value: string): void => undefined);
const mockSQLiteStorage = jest.fn(() => ({ getItemSync: mockGetItemSync, setItemSync: mockSetItemSync }));

jest.mock('expo-sqlite/kv-store', () => ({ SQLiteStorage: mockSQLiteStorage }));

type LastWorkspaceModule = typeof import('@/auth/lastWorkspace');

function load(): LastWorkspaceModule {
  let loaded: LastWorkspaceModule | undefined;
  jest.isolateModules(() => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    loaded = require('@/auth/lastWorkspace') as LastWorkspaceModule;
  });
  if (!loaded) throw new Error('module did not load');
  return loaded;
}

beforeEach(() => {
  mockGetItemSync.mockReset().mockReturnValue(null);
  mockSetItemSync.mockReset();
  mockSQLiteStorage.mockClear();
});

test('remembers a trimmed workspace in its own row of the preferences database and reads it back', () => {
  const store = new Map<string, string>();
  mockGetItemSync.mockImplementation((key) => store.get(key) ?? null);
  mockSetItemSync.mockImplementation((key, value) => { store.set(key, value); });
  const module = load();
  expect(module.readLastWorkspace()).toBe('');
  module.rememberWorkspace('  acme-fleet ');
  expect(mockSQLiteStorage).toHaveBeenCalledWith('NerythPreferences');
  expect(module.readLastWorkspace()).toBe('acme-fleet');
  expect([...store.keys()]).toEqual(['last-workspace-v1']);
});

test('ignores empty, oversized or corrupt values and survives storage failures', () => {
  const module = load();
  module.rememberWorkspace('a');
  module.rememberWorkspace('x'.repeat(256));
  expect(mockSetItemSync).not.toHaveBeenCalled();
  mockGetItemSync.mockReturnValue(' padded ');
  expect(module.readLastWorkspace()).toBe('');
  mockGetItemSync.mockImplementation(() => { throw new Error('locked'); });
  expect(module.readLastWorkspace()).toBe('');
  mockSetItemSync.mockImplementation(() => { throw new Error('locked'); });
  expect(() => module.rememberWorkspace('acme-fleet')).not.toThrow();
});

test('an unavailable database degrades to no remembered workspace', () => {
  mockSQLiteStorage.mockImplementationOnce(() => { throw new Error('native module missing'); });
  const module = load();
  expect(module.readLastWorkspace()).toBe('');
  expect(() => module.rememberWorkspace('acme-fleet')).not.toThrow();
});
