import {
  DeletionReceiptStore,
  deletionReceiptStoreKeys,
} from '@/privacy/deletionReceiptStore';
import * as NativeSecureStore from 'expo-secure-store';
import {
  expoSecureSecretStore,
  scopedSecretName,
  type SecureSecretStore,
} from '@/security/secureStore';

const scope = {
  companyId: '00000000-0000-4000-8000-000000000001',
  principalId: '00000000-0000-4000-8000-000000000002',
};
const otherScope = {
  companyId: '00000000-0000-4000-8000-000000000001',
  principalId: '00000000-0000-4000-8000-000000000003',
};
const operationId = '00000000-0000-4000-8000-000000000004';
const deletionRequestId = '00000000-0000-4000-8000-000000000005';
const closureNonce = '00000000-0000-4000-8000-000000000006';
const vaultSlot = '10000000-0000-4000-8000-000000000001';
const requestedAt = '2026-08-27T09:00:00.000Z';

class TestSecretStore implements SecureSecretStore {
  readonly values = new Map<string, string>();
  readonly reads: string[] = [];
  failCredentialWrite = false;

  async get(key: string): Promise<string | null> {
    this.reads.push(key);
    return this.values.get(key) ?? null;
  }

  async set(key: string, value: string, secretClass: Parameters<SecureSecretStore['set']>[2]): Promise<void> {
    if (this.failCredentialWrite && secretClass === 'PRIVACY_STATUS_TOKEN') throw new Error('native write failed');
    this.values.set(key, value);
  }

  async remove(key: string): Promise<void> {
    this.values.delete(key);
  }
}

function accepted(overrides: Record<string, unknown> = {}) {
  return {
    deletionRequestId,
    status: 'PSEUDONYMIZATION_PENDING',
    requestedAt,
    pseudonymizationComplete: false,
    legalAuditReferencesPreserved: true,
    replayed: false,
    privacyStatusToken: 'privacy-status-secret',
    tokenType: 'Bearer',
    expiresInSeconds: 900,
    access: 'PRIVACY_STATUS_ONLY',
    ...overrides,
  };
}

describe('durable deletion authority', () => {
  it('routes receipt and privacy credential classes through native device-only SecureStore', async () => {
    const setItemAsync = NativeSecureStore.setItemAsync as jest.Mock;
    const getItemAsync = NativeSecureStore.getItemAsync as jest.Mock;
    setItemAsync.mockClear();
    getItemAsync.mockClear();

    await expoSecureSecretStore.set('receipt-key', 'receipt-value', 'DELETION_RECEIPT');
    await expoSecureSecretStore.get('credential-key', 'PRIVACY_STATUS_TOKEN');

    expect(setItemAsync).toHaveBeenCalledWith('receipt-key', 'receipt-value', {
      keychainAccessible: NativeSecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
      requireAuthentication: false,
    });
    expect(getItemAsync).toHaveBeenCalledWith('credential-key', {
      keychainAccessible: NativeSecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
      requireAuthentication: false,
    });
  });

  it('persists only a scoped intent before POST and never stores password or reason material', async () => {
    const secrets = new TestSecretStore();
    const store = new DeletionReceiptStore(secrets, () => Date.parse('2026-08-27T09:00:00.000Z'));

    await store.beginIntent(scope, operationId, vaultSlot);

    const serialized = [...secrets.values.values()].join('\n');
    expect(serialized).not.toContain('current-password');
    expect(serialized).not.toContain('reason-private');
    await expect(store.load()).resolves.toMatchObject({
      state: 'READY',
      authority: { kind: 'INTENT', ...scope, operationId },
      credential: null,
    });
  });

  it('commits the accepted receipt before a separate credential write and preserves it on token failure', async () => {
    const secrets = new TestSecretStore();
    const store = new DeletionReceiptStore(secrets, () => Date.parse('2026-08-27T09:00:00.000Z'));
    const intent = await store.beginIntent(scope, operationId, vaultSlot);
    secrets.failCredentialWrite = true;

    await expect(store.accept(intent, accepted())).resolves.toMatchObject({
      receipt: { kind: 'RECEIPT', deletionRequest: { deletionRequestId } },
      credentialPersisted: false,
    });
    await expect(store.load()).resolves.toMatchObject({
      state: 'READY',
      authority: { kind: 'RECEIPT', deletionRequest: { deletionRequestId } },
      credential: null,
    });
  });

  it('keeps a receipt when its credential expires or is explicitly cleared', async () => {
    const secrets = new TestSecretStore();
    let now = Date.parse('2026-08-27T09:00:00.000Z');
    const store = new DeletionReceiptStore(secrets, () => now);
    const intent = await store.beginIntent(scope, operationId, vaultSlot);
    await store.accept(intent, accepted());
    await expect(store.load()).resolves.toMatchObject({
      state: 'READY', credential: { privacyStatusToken: 'privacy-status-secret' },
    });

    await store.clearCredential(scope);
    await expect(store.load()).resolves.toMatchObject({ state: 'READY', credential: null });

    const secondIntent = await store.beginIntent(scope, operationId, vaultSlot);
    await store.accept(secondIntent, accepted());
    now += 901_000;
    await expect(store.load()).resolves.toMatchObject({ state: 'READY', credential: null });
  });

  it('persists status before publishing and enforces same id, monotonic progress and immutable terminals', async () => {
    const secrets = new TestSecretStore();
    let now = Date.parse('2026-08-27T09:00:00.000Z');
    const store = new DeletionReceiptStore(secrets, () => now);
    const intent = await store.beginIntent(scope, operationId, vaultSlot);
    const { receipt } = await store.accept(intent, accepted());
    expect(receipt.lastVerifiedAt).toBe('2026-08-27T09:00:00.000Z');
    now += 60_000;
    const processing = await store.commitStatus(scope, {
      ...receipt.deletionRequest,
      status: 'PROCESSING',
    });
    expect(processing.lastVerifiedAt).toBe('2026-08-27T09:01:00.000Z');
    await store.commitStatus(scope, {
      ...receipt.deletionRequest,
      status: 'COMPLETED',
      pseudonymizationComplete: true,
    });

    await expect(store.commitStatus(scope, {
      ...receipt.deletionRequest,
      status: 'PROCESSING',
    })).rejects.toThrow('MOBILE_DELETION_STATUS_INVALID_TRANSITION');
    await expect(store.load()).resolves.toEqual({ state: 'QUARANTINED' });
  });

  it.each([
    ['id change', { deletionRequestId: '00000000-0000-4000-8000-000000000099', status: 'PROCESSING' }],
    ['terminal change', { status: 'REJECTED' }],
  ])('quarantines a %s instead of replacing trusted receipt authority', async (_name, mutation) => {
    const secrets = new TestSecretStore();
    const store = new DeletionReceiptStore(secrets);
    const intent = await store.beginIntent(scope, operationId, vaultSlot);
    const { receipt } = await store.accept(intent, accepted({
      status: 'COMPLETED',
      pseudonymizationComplete: true,
    }));

    await expect(store.commitStatus(scope, {
      ...receipt.deletionRequest,
      ...mutation,
      pseudonymizationComplete: mutation.status === 'COMPLETED',
    })).rejects.toThrow();
    await expect(store.load()).resolves.toEqual({ state: 'QUARANTINED' });
  });

  it('quarantines corrupt storage and a cross-principal index without reading another credential', async () => {
    const secrets = new TestSecretStore();
    const store = new DeletionReceiptStore(secrets);
    const intent = await store.beginIntent(scope, operationId, vaultSlot);
    await store.accept(intent, accepted());
    const authorityName = await scopedSecretName('DELETION_RECEIPT', scope.companyId, scope.principalId);
    secrets.values.set(authorityName, '{bad-json');

    await expect(store.load()).resolves.toEqual({ state: 'QUARANTINED' });

    secrets.values.delete(deletionReceiptStoreKeys.quarantine);
    secrets.values.set(deletionReceiptStoreKeys.active, JSON.stringify({ version: 1, ...otherScope }));
    await expect(store.load()).resolves.toEqual({ state: 'QUARANTINED' });
  });

  it('requires an exact durable scope and request marker before completing local deletion closure', async () => {
    const secrets = new TestSecretStore();
    const store = new DeletionReceiptStore(secrets);
    const intent = await store.beginIntent(scope, operationId, vaultSlot);
    const { receipt } = await store.accept(intent, accepted());
    const marker = await store.armLocalClosure(receipt, closureNonce);

    await expect(store.completeLocalClosure(marker)).resolves.toMatchObject({
      closureState: 'COMPLETE',
      deletionRequest: receipt.deletionRequest,
      closureMarker: marker,
    });
    await expect(store.load()).resolves.toMatchObject({
      state: 'READY',
      authority: { kind: 'RECEIPT', closureMarker: marker },
    });
  });

  it('quarantines a closure pointer whose scope or request id differs from its receipt', async () => {
    const secrets = new TestSecretStore();
    const store = new DeletionReceiptStore(secrets);
    const intent = await store.beginIntent(scope, operationId, vaultSlot);
    const { receipt } = await store.accept(intent, accepted());
    const marker = await store.armLocalClosure(receipt, closureNonce);
    secrets.values.set(deletionReceiptStoreKeys.activeClosure, JSON.stringify({
      ...marker,
      deletionRequestId: '00000000-0000-4000-8000-000000000099',
    }));

    await expect(store.loadArmedLocalClosure()).resolves.toEqual({ state: 'QUARANTINED' });
    await expect(store.load()).resolves.toEqual({ state: 'QUARANTINED' });
  });

  it('rejects an authenticated scope mismatch before reading another principal authority or credential', async () => {
    const secrets = new TestSecretStore();
    const store = new DeletionReceiptStore(secrets);
    const intent = await store.beginIntent(scope, operationId, vaultSlot);
    await store.accept(intent, accepted());
    const authorityName = await scopedSecretName('DELETION_RECEIPT', scope.companyId, scope.principalId);
    const credentialName = await scopedSecretName('PRIVACY_STATUS_TOKEN', scope.companyId, scope.principalId);
    secrets.reads.length = 0;

    await expect(store.loadForScope(otherScope)).resolves.toEqual({ state: 'SCOPE_MISMATCH' });
    expect(secrets.reads).not.toContain(authorityName);
    expect(secrets.reads).not.toContain(credentialName);
  });
});
