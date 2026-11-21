import { Platform } from 'react-native';
import { redirectSystemPath } from '@/app/+native-intent';

const id = '10000000-0000-4000-8000-000000000001';
test.each(['work', 'requests', 'assets', 'inbox'])('bridge owns %s native links', (kind) => {
  const path = `neryth://${kind}${kind === 'inbox' ? '' : `/${id}`}`;
  expect(redirectSystemPath({ path, initial: true })).toBe('/');
  expect(redirectSystemPath({ path, initial: false })).toBeNull();
});
test.each([
  `https://example.com/work/${id}`, 'exp+neryth://expo-development-client/?url=http%3A%2F%2Flocalhost',
  'neryth://e2e/transport/offline', 'neryth://e2e/push', 'neryth:///',
  'neryth:%', 'neryth://unsupported',
])('preserves foreign, malformed and development paths: %s', (path) => {
  expect(redirectSystemPath({ path, initial: true })).toBe(path);
  expect(redirectSystemPath({ path, initial: false })).toBe(path);
});

// Expo Router would match these straight to the new detail/sub-page routes and skip authorizeDeepLink,
// so they are swallowed like bridge-owned links (the bridge reports the invalid ones).
test.each([
  `neryth://inbox/${id}`, `neryth://work-order/${id}`, `neryth://request/${id}`,
  `neryth://work/${id}/extra`, 'neryth://work/not-a-uuid', 'neryth://assets/not-a-uuid',
  `neryth://work/${id}?facilityId=forged`, `neryth://assets/${id}#forged`, `neryth://work/${'x'.repeat(513)}`,
  'neryth://more/security', 'neryth://more/privacy', 'neryth://work', `neryth://%77ork/${id}/x`,
  `neryth://(tabs)/(home)/work-order/${id}`, `neryth:///work-order/${id}`, `NERYTH://Inbox/${id}`,
])('does not hand a route-shaped unowned link to the router: %s', (path) => {
  expect(redirectSystemPath({ path, initial: true })).toBe('/');
  expect(redirectSystemPath({ path, initial: false })).toBeNull();
});

test('dev e2e controls still pass through to the router', () => {
  const transport = 'neryth://e2e/transport?state=online&sentinel=NERYTH_DISPOSABLE_MOBILE_E2E';
  expect(redirectSystemPath({ path: transport, initial: false })).toBe(transport);
  expect(redirectSystemPath({ path: transport, initial: true })).toBe(transport);
});

const pushPayload = {
  protocolVersion: 2,
  eventId: '10000000-0000-4000-8000-000000000002',
  eventType: 'RECORD_CHANGED',
  deepLinkHint: { target: 'WORK_ORDER', recordId: id },
};
const pushLink = (payload: unknown) => 'neryth://e2e/push?sentinel=NERYTH_DISPOSABLE_ANDROID_PUSH_CONTROL&payload='
  + encodeURIComponent(JSON.stringify(payload));

function withPushMode(platform: 'android' | 'ios', enabled: boolean, check: () => void) {
  const previous = process.env.EXPO_PUBLIC_NERYTH_E2E_SENTINEL;
  const property = jest.replaceProperty(Platform, 'OS', platform);
  try {
    if (enabled) process.env.EXPO_PUBLIC_NERYTH_E2E_SENTINEL = 'NERYTH_DISPOSABLE_MOBILE_E2E';
    else delete process.env.EXPO_PUBLIC_NERYTH_E2E_SENTINEL;
    check();
  } finally {
    property.restore();
    if (previous === undefined) delete process.env.EXPO_PUBLIC_NERYTH_E2E_SENTINEL;
    else process.env.EXPO_PUBLIC_NERYTH_E2E_SENTINEL = previous;
  }
}

test('suppresses only a validated enabled Android push control and preserves transport behavior', () => {
  withPushMode('android', true, () => {
    const path = pushLink(pushPayload);
    expect(redirectSystemPath({ path, initial: true })).toBe('/');
    expect(redirectSystemPath({ path, initial: false })).toBeNull();
    const transport = 'neryth://e2e/transport?offline=1&sentinel=NERYTH_DISPOSABLE_MOBILE_E2E';
    expect(redirectSystemPath({ path: transport, initial: false })).toBe(transport);
  });
});

test.each([
  pushLink(pushPayload) + '&extra=1',
  pushLink(pushPayload).replace('ANDROID_PUSH_CONTROL', 'WRONG'),
  pushLink({ ...pushPayload, message: 'Disallowed free text' }),
  pushLink({}),
  pushLink(pushPayload).replace(/payload=.*/, 'payload=not-json'),
  pushLink(pushPayload) + '#fragment',
  pushLink(pushPayload).replace('neryth:', 'https:'),
])('leaves malformed push control paths unchanged: %s', (path) => {
  withPushMode('android', true, () => {
    expect(redirectSystemPath({ path, initial: true })).toBe(path);
    expect(redirectSystemPath({ path, initial: false })).toBe(path);
  });
});

test.each([['android', false], ['ios', true]] as const)('does not suppress push for platform %s with mode %s', (platform, enabled) => {
  withPushMode(platform, enabled, () => {
    const path = pushLink(pushPayload);
    expect(redirectSystemPath({ path, initial: true })).toBe(path);
    expect(redirectSystemPath({ path, initial: false })).toBe(path);
  });
});

test('the production-resolved disabled adapter leaves even a valid push control unchanged', () => {
  try {
    jest.isolateModules(() => {
      jest.doMock('@/e2e/developmentE2e', () => jest.requireActual('@/e2e/developmentE2e.disabled'));
      const production = jest.requireActual<typeof import('@/app/+native-intent')>('@/app/+native-intent');
      const path = pushLink(pushPayload);
      expect(production.redirectSystemPath({ path, initial: true })).toBe(path);
      expect(production.redirectSystemPath({ path, initial: false })).toBe(path);
    });
  } finally { jest.dontMock('@/e2e/developmentE2e'); }
});
