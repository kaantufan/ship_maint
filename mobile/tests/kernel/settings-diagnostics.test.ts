import { sanitizeSettingsDiagnostic } from '@/e2e/settingsDiagnostics';

test('settings diagnostics accepts only fixed event names and drops unrelated fields', () => {
  expect(sanitizeSettingsDiagnostic({ event: 'LOCALE_FAILED', error: 'private' })).toEqual({ event: 'LOCALE_FAILED' });
  expect(sanitizeSettingsDiagnostic({ event: 'bad', text: 'private' })).toBeNull();
});

test('settings diagnostics snapshots the event once before validation and serialization', () => {
  let reads = 0;
  const value = { get event() { reads += 1; return reads <= 2 ? 'MOUNT' : 'PRIVATE_SENTINEL'; } };
  expect(sanitizeSettingsDiagnostic(value)).toEqual({ event: 'MOUNT' });
  expect(reads).toBe(1);
});

test('logout diagnostics accept only the new fixed event enums and project no private fields', () => {
  for (const event of ['LOGOUT_PRESS_IN', 'LOGOUT_PRESS', 'LOGOUT_INVOKED', 'LOGOUT_RESOLVED', 'LOGOUT_REJECTED']) {
    expect(sanitizeSettingsDiagnostic({ event, detail: 'private' })).toEqual({ event });
  }
  expect(sanitizeSettingsDiagnostic({ event: 'LOGOUT_REJECTED', error: 'private', sessionId: 'private' }))
    .toEqual({ event: 'LOGOUT_REJECTED' });
});
