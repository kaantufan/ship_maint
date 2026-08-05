import { MemoryAccessSession } from '@/auth/session';

const scope = {
  companyId: '00000000-0000-4000-8000-000000000001',
  principalId: '00000000-0000-4000-8000-000000000002',
};
const tokens = (suffix: string) => ({ accessToken: `access-${suffix}`, refreshToken: `refresh-${suffix}`, tokenType: 'Bearer', expiresInSeconds: 900 });

describe('mobile token session', () => {
  it('single-flights 100 parallel unauthorized responses and never retries an old token', async () => {
    let stored = 'refresh-old';
    const store = {
      get: jest.fn(async () => stored), set: jest.fn(async (_key, value) => { stored = value; }), remove: jest.fn(),
    };
    const refresh = jest.fn(async () => tokens('new'));
    const session = new MemoryAccessSession(scope, store, refresh);
    await session.publishLogin(tokens('old'));
    const replacements = await Promise.all(Array.from({ length: 100 }, () => session.accessTokenAfterUnauthorized('access-old')));
    expect(new Set(replacements)).toEqual(new Set(['access-new']));
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(stored).toBe('refresh-new');
  });

  it('requires sign-in on response loss and preserves secrets/vault data', async () => {
    const store = { get: jest.fn(async () => 'refresh-old'), set: jest.fn(), remove: jest.fn() };
    const session = new MemoryAccessSession(scope, store, async () => { throw new Error('connection reset after response'); });
    await session.publishLogin(tokens('old'));
    await expect(session.refresh()).rejects.toThrow('REFRESH_AMBIGUOUS');
    expect(session.currentState()).toBe('SIGN_IN_REQUIRED');
    expect(session.currentAccessToken()).toBeNull();
    expect(store.remove).not.toHaveBeenCalled();
  });

  it('commits the rotated refresh token before publishing access', async () => {
    const events: string[] = [];
    const store = {
      get: async () => 'refresh-old',
      set: async (_key: string, value: string) => { events.push(`store:${value}`); },
      remove: jest.fn(),
    };
    const session = new MemoryAccessSession(scope, store, async () => tokens('new'));
    await session.publishLogin(tokens('old'));
    events.length = 0;
    await session.refresh();
    events.push(`publish:${session.currentAccessToken()}`);
    expect(events).toEqual(['store:refresh-new', 'publish:access-new']);
  });
});
