const STAGES = ['MARKER_READ', 'OFFLINE_INJECTED', 'URL_PARSE', 'ATTACHMENT_REWRITE', 'MULTIPART_FAULT', 'NATIVE_FETCH'] as const;
const STATUSES = ['START', 'PASS', 'FAIL'] as const;
export type FetchDiagnostic = Readonly<{ stage: typeof STAGES[number]; status: typeof STATUSES[number] }>;

/** Accept only two data properties; never inspect a request or an error. */
export function sanitizeFetchDiagnostic(value: unknown): FetchDiagnostic | null {
  if (!value || typeof value !== 'object') return null;
  try {
    const fields = Object.getOwnPropertyDescriptors(value);
    if (Reflect.ownKeys(fields).length !== 2 || !fields.stage || !fields.status
      || !('value' in fields.stage) || !('value' in fields.status)
      || !STAGES.includes(fields.stage.value) || !STATUSES.includes(fields.status.value)) return null;
    return Object.freeze({ stage: fields.stage.value, status: fields.status.value });
  } catch { return null; }
}
