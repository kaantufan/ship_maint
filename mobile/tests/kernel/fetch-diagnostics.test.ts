import { sanitizeFetchDiagnostic } from '@/e2e/fetchDiagnostics';
describe('payload-free fetch diagnostics', () => {
  it.each(['MARKER_READ', 'OFFLINE_INJECTED', 'URL_PARSE', 'ATTACHMENT_REWRITE', 'MULTIPART_FAULT', 'NATIVE_FETCH'])('accepts fixed stage %s', (stage) => {
    expect(sanitizeFetchDiagnostic({ stage, status: 'FAIL' })).toEqual({ stage, status: 'FAIL' });
  });
  it('rejects extra properties, symbols, unknown values and accessors without invoking them', () => {
    const getter = jest.fn(() => 'NATIVE_FETCH');
    for (const value of [null, { stage: 'PRIVATE', status: 'FAIL' }, { stage: 'NATIVE_FETCH', status: 'SECRET' },
      { stage: 'NATIVE_FETCH', status: 'FAIL', url: 'private' },
      { stage: 'NATIVE_FETCH', status: 'FAIL', [Symbol('private')]: true },
      Object.defineProperty({ status: 'FAIL' }, 'stage', { get: getter })]) {
      expect(sanitizeFetchDiagnostic(value)).toBeNull();
    }
    expect(getter).not.toHaveBeenCalled();
  });
});
