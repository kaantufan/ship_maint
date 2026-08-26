import { Platform } from 'react-native';

const SCREEN_PROTECTION_KEY = 'neryth.root-screen-protection.v1';
const SCREEN_PROTECTION_ERROR = 'SCREEN_PROTECTION_UNAVAILABLE';

export const SCREEN_PROTECTION_ARM_TIMEOUT_MS = 5_000;

export interface ScreenProtectionNative {
  preventScreenCaptureAsync(key: string): Promise<void>;
  enableAppSwitcherProtectionAsync(blurIntensity: number): Promise<void>;
}

export interface ScreenProtectionArm {
  arm(): Promise<void>;
}

type ScreenProtectionPlatform = 'android' | 'ios';
export type ScreenProtectionRecovery = 'RESTART_REQUIRED' | 'RETRYABLE_TIMEOUT';
type ScreenCaptureModule = typeof import('expo-screen-capture');

let moduleFlight: Promise<ScreenCaptureModule> | null = null;
const recoveryByError = new WeakMap<Error, ScreenProtectionRecovery>();

function loadScreenCaptureModule(): Promise<ScreenCaptureModule> {
  if (!moduleFlight) moduleFlight = import('expo-screen-capture');
  return moduleFlight;
}

function unavailable(recovery: ScreenProtectionRecovery): Error {
  const error = new Error(SCREEN_PROTECTION_ERROR);
  recoveryByError.set(error, recovery);
  return error;
}

export function screenProtectionRecoveryFor(error: unknown): ScreenProtectionRecovery {
  return error instanceof Error
    ? recoveryByError.get(error) ?? 'RESTART_REQUIRED'
    : 'RESTART_REQUIRED';
}

function bounded(flight: Promise<void>, timeoutMs: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(unavailable('RETRYABLE_TIMEOUT')), timeoutMs);
    flight.then(
      () => {
        clearTimeout(timeout);
        resolve();
      },
      () => {
        clearTimeout(timeout);
        reject(unavailable('RESTART_REQUIRED'));
      },
    );
  });
}

export class ScreenProtectionController implements ScreenProtectionArm {
  private armFlight: Promise<void> | null = null;
  private captureArmed = false;
  private switcherArmed: boolean;
  private terminalFailure = false;

  constructor(
    private readonly native: ScreenProtectionNative,
    private readonly platform: ScreenProtectionPlatform,
  ) {
    this.switcherArmed = platform !== 'ios';
  }

  arm(): Promise<void> {
    if (this.terminalFailure) return Promise.reject(unavailable('RESTART_REQUIRED'));
    if (this.captureArmed && this.switcherArmed) return Promise.resolve();

    if (!this.armFlight) {
      const flight = this.armMissingSteps()
        .catch(() => {
          this.terminalFailure = true;
          throw unavailable('RESTART_REQUIRED');
        })
        .finally(() => {
          if (this.armFlight === flight) this.armFlight = null;
        });
      this.armFlight = flight;
    }

    return bounded(this.armFlight, SCREEN_PROTECTION_ARM_TIMEOUT_MS);
  }

  private async armMissingSteps(): Promise<void> {
    if (!this.captureArmed) {
      await this.native.preventScreenCaptureAsync(SCREEN_PROTECTION_KEY);
      this.captureArmed = true;
    }
    if (!this.switcherArmed) {
      await this.native.enableAppSwitcherProtectionAsync(1);
      this.switcherArmed = true;
    }
  }
}

export const productionScreenProtection: ScreenProtectionArm = new ScreenProtectionController(
  {
    preventScreenCaptureAsync: async (key) => {
      const screenCapture = await loadScreenCaptureModule();
      await screenCapture.preventScreenCaptureAsync(key);
    },
    enableAppSwitcherProtectionAsync: async (blurIntensity) => {
      const screenCapture = await loadScreenCaptureModule();
      await screenCapture.enableAppSwitcherProtectionAsync(blurIntensity);
    },
  },
  Platform.OS === 'ios' ? 'ios' : 'android',
);
