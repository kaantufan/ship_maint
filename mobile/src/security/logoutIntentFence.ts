import * as NativeLogoutIntentFence from 'neryth-session-fence';

const NONCE_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export type LogoutIntentDescriptor = Readonly<{
  purpose: 'LOGOUT_CLOSURE';
  closureId: string;
  vaultSlot: string;
  companyId: string;
  principalId: string;
}>;

export type LogoutIntentReceipt = Readonly<{
  version: 1;
  nonce: string;
  purpose?: 'LOGOUT_CLOSURE';
  closureId?: string;
  vaultSlot?: string;
  companyId?: string;
  principalId?: string;
}>;

export type LogoutIntentFence = {
  begin(descriptor?: LogoutIntentDescriptor): Promise<LogoutIntentReceipt>;
  read(): Promise<LogoutIntentReceipt | null>;
  clear(receipt: LogoutIntentReceipt): Promise<void>;
};

function normalize(value: unknown): LogoutIntentReceipt {
  if (!value || typeof value !== 'object') throw new Error('NATIVE_LOGOUT_INTENT_INVALID');
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record);
  const hasDescriptor = record.purpose !== undefined
    || record.closureId !== undefined
    || record.vaultSlot !== undefined
    || record.companyId !== undefined
    || record.principalId !== undefined;
  const boundedOpaque = (key: string): boolean => typeof record[key] === 'string'
    && (record[key] as string).length >= 1
    && (record[key] as string).length <= 256;
  if (record.version !== 1 || typeof record.nonce !== 'string' || !NONCE_PATTERN.test(record.nonce)
    || (hasDescriptor && (record.purpose !== 'LOGOUT_CLOSURE'
      || !boundedOpaque('closureId')
      || !boundedOpaque('vaultSlot')
      || !boundedOpaque('companyId')
      || !boundedOpaque('principalId')))
    || keys.some((key) => ![
      'version', 'nonce', 'purpose', 'closureId', 'vaultSlot', 'companyId', 'principalId',
    ].includes(key))) {
    throw new Error('NATIVE_LOGOUT_INTENT_INVALID');
  }
  return Object.freeze({
    version: 1 as const,
    nonce: record.nonce,
    ...(hasDescriptor ? {
      purpose: 'LOGOUT_CLOSURE' as const,
      closureId: record.closureId as string,
      vaultSlot: record.vaultSlot as string,
      companyId: record.companyId as string,
      principalId: record.principalId as string,
    } : {}),
  });
}

export const nativeLogoutIntentFence: LogoutIntentFence = Object.freeze({
  async begin(descriptor?: LogoutIntentDescriptor) {
    try {
      const nativeBegin = descriptor === undefined
        ? NativeLogoutIntentFence.begin()
        : NativeLogoutIntentFence.begin(descriptor);
      const receipt = normalize(await nativeBegin);
      if (descriptor !== undefined && (
        receipt.purpose !== descriptor.purpose
        || receipt.closureId !== descriptor.closureId
        || receipt.vaultSlot !== descriptor.vaultSlot
        || receipt.companyId !== descriptor.companyId
        || receipt.principalId !== descriptor.principalId
      )) {
        throw new Error('NATIVE_LOGOUT_INTENT_DESCRIPTOR_MISMATCH');
      }
      return receipt;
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
