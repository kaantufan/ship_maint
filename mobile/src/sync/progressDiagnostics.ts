const STAGES = ['SCHEDULE', 'TIMER', 'DRAIN', 'RECEIPT', 'NEXT_DUE', 'LOAD_BATCH', 'SUBMIT', 'POLL', 'APPLY_RECEIPT', 'CONVERGE',
  'API_REQUEST', 'API_FETCH', 'API_TIMEOUT', 'API_ABORT', 'API_SESSION', 'API_REFRESH', 'API_CONTRACT', 'API_JSON', 'API_HTTP', 'API_PROTOCOL'] as const;
const STATUSES = ['START', 'PASS', 'FAIL', 'SKIP', 'WAIT', 'REARM', 'STOP', 'IDLE'] as const;
const STATES = ['UNKNOWN', 'QUEUED', 'ACCEPTED', 'RETRYABLE', 'TERMINAL', 'QUARANTINED', 'FROZEN'] as const;
export type SyncProgressPoint = Readonly<{ stage: typeof STAGES[number]; status: typeof STATUSES[number]; state: typeof STATES[number] }>;
export type SyncProgressDiagnostic = SyncProgressPoint & Readonly<{
  foreground: boolean; online: boolean; fullAuthority: boolean; generationCurrent: boolean;
  engineCurrent: boolean; engineGuardChecked: boolean; onlineFlight: boolean; progressFlight: boolean; timerScheduled: boolean;
}>;
export type SyncProgressSink = (event: SyncProgressDiagnostic) => void;

/** Data descriptors only: never evaluate accessors or retain unknown payload fields. */
export function sanitizeSyncProgressDiagnostic(value: unknown): SyncProgressDiagnostic | null {
  if (!value || typeof value !== 'object') return null;
  try {
    const fields = Object.getOwnPropertyDescriptors(value);
    const booleans = ['foreground', 'online', 'fullAuthority', 'generationCurrent', 'engineCurrent', 'engineGuardChecked', 'onlineFlight', 'progressFlight', 'timerScheduled'];
    const names = ['stage', 'status', 'state', ...booleans];
    if (Reflect.ownKeys(fields).length !== names.length || names.some((name) => !fields[name] || !('value' in fields[name]!))) return null;
    const result = Object.fromEntries(names.map((name) => [name, fields[name]!.value]));
    if (!STAGES.includes(result.stage) || !STATUSES.includes(result.status) || !STATES.includes(result.state)
      || booleans.some((name) => typeof result[name] !== 'boolean')) return null;
    return Object.freeze(result) as SyncProgressDiagnostic;
  } catch { return null; }
}

export function emitSyncProgress(sink: ((point: SyncProgressPoint) => void) | undefined, point: SyncProgressPoint): void {
  try {
    if (sink) void Promise.resolve(sink(point)).catch(() => undefined);
  } catch { /* Optional diagnostics never change sync behavior. */ }
}
