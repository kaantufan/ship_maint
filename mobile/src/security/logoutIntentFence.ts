import * as NativeLogoutIntentFence from 'neryth-session-fence';

const NONCE_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export type LogoutIntentReceipt = Readonly<{
  version: 1;
  nonce: string;
}>;

export type LogoutIntentFence = {
  begin(): Promise<LogoutIntentReceipt>;
  read(): Promise<LogoutIntentReceipt | null>;
  clear(receipt: LogoutIntentReceipt): Promise<void>;
};

function normalize(value: unknown): LogoutIntentReceipt {
  if (!value || typeof value !== 'object') throw new Error('NATIVE_LOGOUT_INTENT_INVALID');
  const record = value as Record<string, unknown>;
  if (record.version !== 1 || typeof record.nonce !== 'string' || !NONCE_PATTERN.test(record.nonce)
    || Object.keys(record).some((key) => key !== 'version' && key !== 'nonce')) {
    throw new Error('NATIVE_LOGOUT_INTENT_INVALID');
  }
  return Object.freeze({ version: 1, nonce: record.nonce });
}

export const nativeLogoutIntentFence: LogoutIntentFence = Object.freeze({
  async begin() {
    try {
      return normalize(await NativeLogoutIntentFence.begin());
    } catch {
      throw new Error('NATIVE_LOGOUT_INTENT_BEGIN_FAILED');
    }
  },
  async read() {
    try {
      const value = await NativeLogoutIntentFence.read();
      return value === null ? null : normalize(value);
    } catch {
      throw new Error('NATIVE_LOGOUT_INTENT_READ_FAILED');
    }
  },
  async clear(receipt) {
    const normalized = normalize(receipt);
    try {
      await NativeLogoutIntentFence.clear(normalized.nonce);
    } catch {
      throw new Error('NATIVE_LOGOUT_INTENT_CLEAR_FAILED');
    }
  },
});
