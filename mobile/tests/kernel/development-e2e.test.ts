import { parseDevelopmentE2eTransportControl } from '@/e2e/developmentE2e';
import * as Linking from 'expo-linking';

jest.mock('expo-constants', () => {
  const ExecutionEnvironment = { Bare: 'bare', Standalone: 'standalone', StoreClient: 'storeClient' };
  return {
    __esModule: true,
    default: { executionEnvironment: ExecutionEnvironment.Bare, expoConfig: { scheme: 'neryth' } },
    ExecutionEnvironment,
  };
});

describe('development E2E deep-link control', () => {
  const previousMode = process.env.EXPO_PUBLIC_NERYTH_E2E_SENTINEL;

  beforeAll(() => {
    process.env.EXPO_PUBLIC_NERYTH_E2E_SENTINEL = 'NERYTH_DISPOSABLE_MOBILE_E2E';
  });

  afterAll(() => {
    if (previousMode === undefined) delete process.env.EXPO_PUBLIC_NERYTH_E2E_SENTINEL;
    else process.env.EXPO_PUBLIC_NERYTH_E2E_SENTINEL = previousMode;
  });

  it('parses Expo Linking path semantics for exact offline and online controls', () => {
    expect(Linking.parse('neryth://e2e/transport?state=offline&sentinel=NERYTH_DISPOSABLE_MOBILE_E2E')).toMatchObject({
      scheme: 'neryth', hostname: 'e2e', path: 'transport',
      queryParams: { state: 'offline', sentinel: 'NERYTH_DISPOSABLE_MOBILE_E2E' },
    });
    expect(parseDevelopmentE2eTransportControl(
      'neryth://e2e/transport?state=offline&sentinel=NERYTH_DISPOSABLE_MOBILE_E2E',
    )).toBe(true);
    expect(parseDevelopmentE2eTransportControl(
      'neryth://e2e/transport?state=online&sentinel=NERYTH_DISPOSABLE_MOBILE_E2E',
    )).toBe(false);
  });

  it.each([
    'https://e2e/transport?state=offline&sentinel=NERYTH_DISPOSABLE_MOBILE_E2E',
    'neryth://wrong/transport?state=offline&sentinel=NERYTH_DISPOSABLE_MOBILE_E2E',
    'neryth://e2e/wrong?state=offline&sentinel=NERYTH_DISPOSABLE_MOBILE_E2E',
    'neryth://e2e/transport?state=offline&sentinel=wrong',
    'neryth://e2e/transport?state=unknown&sentinel=NERYTH_DISPOSABLE_MOBILE_E2E',
  ])('rejects a hostile or inexact control URL: %s', (url) => {
    expect(parseDevelopmentE2eTransportControl(url)).toBeNull();
  });
});
