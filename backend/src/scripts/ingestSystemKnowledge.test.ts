import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  readFile: vi.fn(),
  ingest: vi.fn(),
  disconnect: vi.fn(),
}));

vi.mock('node:fs/promises', () => ({ readFile: mocks.readFile }));
vi.mock('../config/database', () => ({ prisma: { $disconnect: mocks.disconnect } }));
vi.mock('../services/ai/systemKbIngestionService', () => ({ ingestSystemKbDocument: mocks.ingest }));

describe('system knowledge ingestion CLI', () => {
  const originalArgv = process.argv;
  const originalExitCode = process.exitCode;

  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    process.exitCode = undefined;
  });

  afterEach(() => {
    process.argv = originalArgv;
    process.exitCode = originalExitCode;
    vi.restoreAllMocks();
  });

  it('reads only a local file and emits a bounded ingestion receipt', async () => {
    process.argv = ['node', 'ingest', '--file', './guide.md', '--slug', 'guide', '--version', '1.0.0', '--title', 'Guide', '--language', 'tr'];
    mocks.readFile.mockResolvedValue('# Guide');
    mocks.ingest.mockResolvedValue({ id: 'doc-1', unchanged: false, chunkCount: 1 });
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);

    await import('./ingestSystemKnowledge');
    await vi.waitFor(() => expect(mocks.disconnect).toHaveBeenCalledTimes(1));

    expect(mocks.readFile).toHaveBeenCalledWith(expect.stringMatching(/guide\.md$/), 'utf8');
    expect(mocks.ingest).toHaveBeenCalledWith(expect.anything(), {
      slug: 'guide', language: 'tr', version: '1.0.0', title: 'Guide', markdown: '# Guide',
    });
    expect(JSON.parse(String(log.mock.calls[0][0]))).toEqual({
      id: 'doc-1', unchanged: false, chunkCount: 1, source: 'local-file', file: 'guide.md',
    });
  });

  it.each([
    [['node', 'ingest', '--file', 'https://example.test/guide.md', '--slug', 'guide', '--version', '1'], 'SYSTEM_KB_LOCAL_FILE_REQUIRED'],
    [['node', 'ingest', '--file', './guide.md', '--slug', 'guide'], 'Usage:'],
  ])('fails closed and disconnects for invalid CLI input', async (argv, message) => {
    process.argv = argv;
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await import('./ingestSystemKnowledge');
    await vi.waitFor(() => expect(mocks.disconnect).toHaveBeenCalledTimes(1));
    expect(error).toHaveBeenCalledWith(expect.stringContaining(message));
    expect(mocks.readFile).not.toHaveBeenCalled();
    expect(mocks.ingest).not.toHaveBeenCalled();
    expect(process.exitCode).toBe(1);
  });
});
