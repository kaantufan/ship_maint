import {
  SCREEN_PROTECTION_ARM_TIMEOUT_MS,
  ScreenProtectionController,
  screenProtectionRecoveryFor,
  type ScreenProtectionNative,
} from '@/security/screenProtection';

function nativeFixture(overrides: Partial<ScreenProtectionNative> = {}): ScreenProtectionNative {
  return {
    preventScreenCaptureAsync: jest.fn(async () => undefined),
    enableAppSwitcherProtectionAsync: jest.fn(async () => undefined),
    ...overrides,
  };
}

describe('root screen protection controller', () => {
  afterEach(() => jest.useRealTimers());

  it('single-flights the fixed-key iOS arm and never re-enters native capture protection', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const native = nativeFixture({
      preventScreenCaptureAsync: jest.fn(async () => gate),
    });
    const protection = new ScreenProtectionController(native, 'ios');

    const first = protection.arm();
    const overlapping = protection.arm();
    expect(native.preventScreenCaptureAsync).toHaveBeenCalledTimes(1);
    expect(native.preventScreenCaptureAsync).toHaveBeenCalledWith(expect.stringMatching(/^neryth\./));

    release();
    await Promise.all([first, overlapping]);
    await protection.arm();

    expect(native.preventScreenCaptureAsync).toHaveBeenCalledTimes(1);
    expect(native.enableAppSwitcherProtectionAsync).toHaveBeenCalledTimes(1);
    expect(native.enableAppSwitcherProtectionAsync).toHaveBeenCalledWith(1);
  });

  it('bounds a hung arm without starting an overlapping native call on foreground retry', async () => {
    jest.useFakeTimers();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const native = nativeFixture({
      preventScreenCaptureAsync: jest.fn(async () => gate),
    });
    const protection = new ScreenProtectionController(native, 'ios');

    const first = protection.arm().catch((error: unknown) => error);
    await jest.advanceTimersByTimeAsync(SCREEN_PROTECTION_ARM_TIMEOUT_MS);
    const timeoutError = await first;
    expect(timeoutError).toBeInstanceOf(Error);
    expect((timeoutError as Error).message).toBe('SCREEN_PROTECTION_UNAVAILABLE');
    expect(screenProtectionRecoveryFor(timeoutError)).toBe('RETRYABLE_TIMEOUT');

    const retry = protection.arm();
    expect(native.preventScreenCaptureAsync).toHaveBeenCalledTimes(1);
    release();
    await retry;

    expect(native.preventScreenCaptureAsync).toHaveBeenCalledTimes(1);
    expect(native.enableAppSwitcherProtectionAsync).toHaveBeenCalledTimes(1);
  });

  it('latches an ambiguous native rejection and exposes no native error detail', async () => {
    const enableAppSwitcherProtectionAsync = jest
      .fn<Promise<void>, [number]>()
      .mockRejectedValueOnce(new Error('private native diagnostic'))
      .mockResolvedValueOnce(undefined);
    const native = nativeFixture({ enableAppSwitcherProtectionAsync });
    const protection = new ScreenProtectionController(native, 'ios');

    const firstError = await protection.arm().catch((error: unknown) => error);
    expect(firstError).toBeInstanceOf(Error);
    expect((firstError as Error).message).toBe('SCREEN_PROTECTION_UNAVAILABLE');
    expect((firstError as Error).message).not.toContain('private native diagnostic');
    expect(screenProtectionRecoveryFor(firstError)).toBe('RESTART_REQUIRED');

    const retryError = await protection.arm().catch((error: unknown) => error);
    expect(screenProtectionRecoveryFor(retryError)).toBe('RESTART_REQUIRED');
    expect(native.preventScreenCaptureAsync).toHaveBeenCalledTimes(1);
    expect(enableAppSwitcherProtectionAsync).toHaveBeenCalledTimes(1);
  });

  it('uses FLAG_SECURE capture protection without invoking the iOS-only switcher API on Android', async () => {
    const native = nativeFixture();
    const protection = new ScreenProtectionController(native, 'android');

    await protection.arm();

    expect(native.preventScreenCaptureAsync).toHaveBeenCalledTimes(1);
    expect(native.enableAppSwitcherProtectionAsync).not.toHaveBeenCalled();
  });
});
