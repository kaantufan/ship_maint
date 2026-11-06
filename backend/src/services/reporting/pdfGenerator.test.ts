import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  browserClose: vi.fn(),
  executablePath: vi.fn(),
  launch: vi.fn(),
  pagePdf: vi.fn(),
  setContent: vi.fn(),
  systemChromiumExists: vi.fn(),
  waitForNetworkIdle: vi.fn(),
}));

vi.mock('fs', () => ({
  existsSync: mocks.systemChromiumExists,
}));

vi.mock('@sparticuz/chromium', () => ({
  default: {
    args: ['--headless'],
    executablePath: mocks.executablePath,
  },
}));

vi.mock('puppeteer-core', () => ({
  default: {
    launch: mocks.launch,
  },
}));

vi.mock('../../config/logger', () => ({
  default: {
    error: vi.fn(),
    info: vi.fn(),
  },
}));

import { generatePDF, PdfCapacityError } from './pdfGenerator';

describe('generatePDF', () => {
  beforeEach(() => {
    vi.clearAllMocks();

    mocks.systemChromiumExists.mockReturnValue(false);
    mocks.executablePath.mockResolvedValue('/tmp/chromium');
    mocks.pagePdf.mockResolvedValue(new Uint8Array(Buffer.from('%PDF-test')));
    mocks.launch.mockResolvedValue({
      close: mocks.browserClose,
      newPage: vi.fn().mockResolvedValue({
        pdf: mocks.pagePdf,
        setContent: mocks.setContent,
        waitForNetworkIdle: mocks.waitForNetworkIdle,
      }),
    });
  });

  it('waits for loaded content and an explicit network-idle boundary', async () => {
    const result = await generatePDF('<html><body>Neryth</body></html>');

    expect(mocks.setContent).toHaveBeenCalledWith(
      '<html><body>Neryth</body></html>',
      {
        waitUntil: ['load', 'domcontentloaded'],
        timeout: 30000,
      },
    );
    expect(mocks.waitForNetworkIdle).toHaveBeenCalledWith({ timeout: 30000 });
    expect(mocks.setContent.mock.invocationCallOrder[0])
      .toBeLessThan(mocks.waitForNetworkIdle.mock.invocationCallOrder[0]);
    expect(result.subarray(0, 5).toString()).toBe('%PDF-');
    expect(mocks.browserClose).toHaveBeenCalledOnce();
  });

  it('disables Alpine crashpad when launching the packaged system Chromium', async () => {
    mocks.systemChromiumExists.mockImplementation((candidate: string) => candidate === '/usr/bin/chromium');

    await generatePDF('<html><body>Neryth</body></html>');

    expect(mocks.executablePath).not.toHaveBeenCalled();
    expect(mocks.launch).toHaveBeenCalledWith(expect.objectContaining({
      executablePath: '/usr/bin/chromium',
      args: expect.arrayContaining([
        '--disable-crash-reporter',
        '--disable-crashpad-for-testing',
      ]),
    }));
  });

  it('caps live browsers and the wait queue, then drains in order', async () => {
    const gates: Array<() => void> = [];
    mocks.launch.mockImplementation(() => new Promise((resolve) => {
      gates.push(() => resolve({
        close: mocks.browserClose,
        newPage: vi.fn().mockResolvedValue({
          pdf: mocks.pagePdf,
          setContent: mocks.setContent,
          waitForNetworkIdle: mocks.waitForNetworkIdle,
        }),
      }));
    }));
    const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

    // 2 running + 8 queued is the ceiling; the 11th request is shed.
    const accepted = Array.from({ length: 10 }, () => generatePDF('<html></html>'));
    await tick();
    expect(mocks.launch).toHaveBeenCalledTimes(2);
    await expect(generatePDF('<html></html>')).rejects.toMatchObject({
      statusCode: 503,
      code: 'PDF_CAPACITY_EXCEEDED',
    });
    await expect(generatePDF('<html></html>')).rejects.toBeInstanceOf(PdfCapacityError);

    // Finishing one browser starts exactly one queued job.
    gates.shift()!();
    await tick();
    await tick();
    expect(mocks.launch).toHaveBeenCalledTimes(3);

    while (gates.length > 0 || mocks.launch.mock.calls.length < 10) {
      gates.shift()?.();
      await tick();
    }
    gates.forEach((release) => release());
    await expect(Promise.all(accepted)).resolves.toHaveLength(10);
    expect(mocks.browserClose).toHaveBeenCalledTimes(10);
  });

  it('frees its slot when launching fails', async () => {
    mocks.launch.mockRejectedValue(new Error('no chromium'));
    for (let i = 0; i < 12; i += 1) {
      await expect(generatePDF('<html></html>')).rejects.toThrow('PDF generation failed: no chromium');
    }
  });
});
