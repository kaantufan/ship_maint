import { EvidenceError } from './types';

const STAGES = ['AUTHORITY', 'SOURCE', 'REENCODE', 'PREPARED_URI', 'DIRECTORIES', 'READ', 'INSPECT', 'KEY', 'NONCE', 'ENCRYPT', 'MANIFEST', 'WRITE', 'PROMOTE', 'DRAFT_SAVE', 'CLEANUP'] as const;
const CODES = ['CAMERA_CACHE_MISSING', 'EVIDENCE_FORMAT_INVALID', 'EVIDENCE_METADATA_PRESENT',
  'EVIDENCE_DISPLAY_NAME_INVALID', 'EVIDENCE_OVERSIZE', 'EVIDENCE_LIMIT_REACHED', 'EVIDENCE_LOW_STORAGE',
  'EVIDENCE_KEY_MISSING', 'EVIDENCE_KEY_INVALID', 'EVIDENCE_ENCRYPTION_FAILED',
  'EVIDENCE_PLAINTEXT_CLEANUP_FAILED', 'EVIDENCE_PERSISTENCE_FAILED', 'MOBILE_RUNTIME_GENERATION_STALE',
  'NATIVE_UNKNOWN'] as const;
export type EvidenceDiagnostic = Readonly<{
  stage: typeof STAGES[number];
  status: 'START' | 'PASS' | 'FAIL';
  code: typeof CODES[number] | null;
}>;
export type EvidenceDiagnosticSink = (event: EvidenceDiagnostic) => void;

/** Reconstruct a strict projection; unknown fields and accessors are never persisted. */
export function sanitizeEvidenceDiagnostic(value: unknown): EvidenceDiagnostic | null {
  if (!value || typeof value !== 'object') return null;
  try {
    const fields = Object.getOwnPropertyDescriptors(value);
    if (Reflect.ownKeys(fields).length !== 3 || Object.keys(fields).sort().join(',') !== 'code,stage,status') return null;
    if (Object.values(fields).some((field) => !('value' in field))) return null;
    const { stage, status, code } = Object.fromEntries(Object.entries(fields).map(([key, field]) => [key, field.value]));
    if (!STAGES.includes(stage) || !['START', 'PASS', 'FAIL'].includes(status)
      || (status === 'FAIL' ? !CODES.includes(code) : code !== null)) return null;
    return Object.freeze({ stage, status, code });
  } catch { return null; }
}

export function createEvidenceDiagnostics(sink?: EvidenceDiagnosticSink) {
  let active: EvidenceDiagnostic['stage'] | null = null;
  const emit = (event: EvidenceDiagnostic) => {
    try { sink?.(event); } catch { /* Diagnostics never change evidence authority or persistence. */ }
  };
  const finish = () => {
    if (active) emit({ stage: active, status: 'PASS', code: null });
    active = null;
  };
  return {
    start(stage: EvidenceDiagnostic['stage']) {
      finish();
      active = stage;
      emit({ stage, status: 'START', code: null });
    },
    finish,
    fail(error: unknown) {
      let code: EvidenceDiagnostic['code'] = 'NATIVE_UNKNOWN';
      try {
        if (error instanceof EvidenceError && CODES.includes(error.code)) code = error.code;
        else if (error instanceof Error && error.message === 'MOBILE_RUNTIME_GENERATION_STALE') code = 'MOBILE_RUNTIME_GENERATION_STALE';
      } catch { /* Hostile exception accessors cannot break failure handling. */ }
      if (active) emit({ stage: active, status: 'FAIL', code });
      active = null;
    },
  };
}

/** Preserve actionable codes without propagating arbitrary exception messages or causes. */
export function safeEvidenceMutationError(error: unknown): Error {
  try {
    if (error instanceof EvidenceError && CODES.includes(error.code)) return new EvidenceError(error.code);
  } catch { /* Only trusted codes cross the component boundary. */ }
  return new Error('EVIDENCE_DRAFT_MUTATION_FAILED');
}
