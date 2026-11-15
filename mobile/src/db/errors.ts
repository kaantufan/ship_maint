export type VaultErrorCode =
  | 'KEY_MISSING'
  | 'KEY_INVALIDATED'
  | 'INVALID_KEY'
  | 'SQLCIPHER_UNAVAILABLE'
  | 'INTEGRITY_FAILED'
  | 'DATABASE_MISSING'
  | 'MIGRATION_BLOCKED'
  | 'VAULT_SCOPE_MISMATCH'
  | 'CLOSE_FAILED';

export class VaultError extends Error {
  public readonly recoveryState: 'KEY_LOST' | 'CORRUPT' | 'MIGRATION_BLOCKED' | 'LOCKED';

  constructor(public readonly code: VaultErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'VaultError';
    this.recoveryState = code === 'KEY_MISSING' || code === 'KEY_INVALIDATED'
      ? 'KEY_LOST'
      : code === 'MIGRATION_BLOCKED'
        ? 'MIGRATION_BLOCKED'
        : code === 'VAULT_SCOPE_MISMATCH' || code === 'CLOSE_FAILED'
          ? 'LOCKED'
          : 'CORRUPT';
  }
}
