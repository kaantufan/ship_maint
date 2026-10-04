export const SETTINGS_DIAGNOSTIC_EVENTS = [
  'MOUNT', 'LOCALE_PRESS', 'LOCALE_IGNORED_BUSY', 'LOCALE_START', 'LOCALE_APPLIED',
  'LOCALE_FAILED', 'THEME_PRESS', 'THEME_APPLIED', 'THEME_FAILED',
  'LOGOUT_PRESS_IN', 'LOGOUT_PRESS', 'LOGOUT_INVOKED', 'LOGOUT_RESOLVED', 'LOGOUT_REJECTED',
] as const;

export type SettingsDiagnosticEvent = typeof SETTINGS_DIAGNOSTIC_EVENTS[number];
export type SettingsDiagnostic = Readonly<{ event: SettingsDiagnosticEvent }>;

export function sanitizeSettingsDiagnostic(value: unknown): SettingsDiagnostic | null {
  if (!value || typeof value !== 'object' || Array.isArray(value) || !('event' in value)) return null;
  const event = value.event;
  if (typeof event !== 'string' || !(SETTINGS_DIAGNOSTIC_EVENTS as readonly string[]).includes(event)) return null;
  return Object.freeze({ event: event as SettingsDiagnosticEvent });
}
