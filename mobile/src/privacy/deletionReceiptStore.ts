import { z } from 'zod/v3';
import {
  MobileDeletionRequestCreateResponseSchema,
  MobileDeletionRequestStatusSchema,
  type MobileDeletionRequestStatusValue,
} from '@neryth/shared/mobile';
import type { SecureSecretStore } from '@/security/secureStore';
import { scopedSecretName } from '@/security/secureStore';

const ACTIVE_DELETION_AUTHORITY_KEY = 'neryth.deletion-authority.active.v1';
const ACTIVE_DELETION_CLOSURE_KEY = 'neryth.deletion-closure.active.v1';
const DELETION_QUARANTINE_KEY = 'neryth.deletion-authority.quarantine.v1';
const MAX_STORED_VALUE_LENGTH = 32_768;
const MAX_PRIVACY_CREDENTIAL_LIFETIME_SECONDS = 86_400;

const ScopeSchema = z.object({
  companyId: z.string().uuid(),
  principalId: z.string().uuid(),
}).strict();

const IndexSchema = ScopeSchema.extend({ version: z.literal(1) }).strict();

const IntentSchema = ScopeSchema.extend({
  version: z.literal(1),
  kind: z.literal('INTENT'),
  operationId: z.string().uuid(),
  vaultSlot: z.string().uuid(),
  createdAt: z.string().datetime({ offset: true }),
}).strict();

const DeletionStatusSchema = z.object({
  deletionRequestId: z.string().uuid(),
  status: z.enum(['PSEUDONYMIZATION_PENDING', 'PROCESSING', 'COMPLETED', 'REJECTED']),
  requestedAt: z.string().datetime({ offset: true }),
  pseudonymizationComplete: z.boolean(),
  legalAuditReferencesPreserved: z.literal(true),
}).strict().superRefine((value, context) => {
  if (value.pseudonymizationComplete !== (value.status === 'COMPLETED')) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['pseudonymizationComplete'],
      message: 'Deletion completion flag does not match the authoritative status',
    });
  }
});

const ClosureMarkerSchema = ScopeSchema.extend({
  version: z.literal(1),
  deletionRequestId: z.string().uuid(),
  nonce: z.string().uuid(),
  vaultSlot: z.string().uuid(),
}).strict();

const ReceiptSchema = ScopeSchema.extend({
  version: z.literal(1),
  kind: z.literal('RECEIPT'),
  deletionRequest: DeletionStatusSchema,
  vaultSlot: z.string().uuid(),
  lastVerifiedAt: z.string().datetime({ offset: true }),
  closureState: z.enum(['PENDING', 'COMPLETE']),
  closureMarker: ClosureMarkerSchema.nullable(),
}).strict().superRefine((value, context) => {
  if (value.closureMarker && (
    !sameScope(value, value.closureMarker)
    || value.closureMarker.deletionRequestId !== value.deletionRequest.deletionRequestId
    || value.closureMarker.vaultSlot !== value.vaultSlot
  )) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['closureMarker'],
      message: 'Deletion closure marker does not match receipt authority',
    });
  }
});

const AuthoritySchema = z.union([IntentSchema, ReceiptSchema]);

const CredentialSchema = ScopeSchema.extend({
  version: z.literal(1),
  deletionRequestId: z.string().uuid(),
  privacyStatusToken: z.string().min(1).max(16_384).refine(
    (value) => value.trim() === value && !/\s/.test(value),
    'Invalid privacy status credential',
  ),
  expiresAt: z.string().datetime({ offset: true }),
}).strict();

export type DeletionScope = Readonly<{ companyId: string; principalId: string }>;
export type DurableDeletionRequest = Readonly<{
  deletionRequestId: string;
  status: MobileDeletionRequestStatusValue;
  requestedAt: string;
  pseudonymizationComplete: boolean;
  legalAuditReferencesPreserved: true;
}>;
export type DurableDeletionIntent = Readonly<DeletionScope & {
  version: 1;
  kind: 'INTENT';
  operationId: string;
  vaultSlot: string;
  createdAt: string;
}>;
export type DurableDeletionReceipt = Readonly<DeletionScope & {
  version: 1;
  kind: 'RECEIPT';
  deletionRequest: DurableDeletionRequest;
  vaultSlot: string;
  lastVerifiedAt: string;
  closureState: 'PENDING' | 'COMPLETE';
  closureMarker: DurableDeletionClosureMarker | null;
}>;
export type DurableDeletionClosureMarker = Readonly<DeletionScope & {
  version: 1;
  deletionRequestId: string;
  nonce: string;
  vaultSlot: string;
}>;
export type DurableDeletionAuthority = DurableDeletionIntent | DurableDeletionReceipt;
export type DurablePrivacyStatusCredential = Readonly<DeletionScope & {
  version: 1;
  deletionRequestId: string;
  privacyStatusToken: string;
  expiresAt: string;
}>;

export type DeletionAuthorityLoadResult =
  | Readonly<{ state: 'NONE' }>
  | Readonly<{ state: 'SCOPE_MISMATCH' }>
  | Readonly<{ state: 'QUARANTINED' }>
  | Readonly<{
    state: 'READY';
    authority: DurableDeletionAuthority;
    credential: DurablePrivacyStatusCredential | null;
  }>;

export type DeletionClosureLoadResult =
  | Readonly<{ state: 'NONE' }>
  | Readonly<{ state: 'QUARANTINED' }>
  | Readonly<{
    state: 'READY';
    marker: DurableDeletionClosureMarker;
    receipt: DurableDeletionReceipt;
    credential: DurablePrivacyStatusCredential | null;
  }>;

const STATUS_RANK: Readonly<Record<MobileDeletionRequestStatusValue, number>> = Object.freeze({
  PSEUDONYMIZATION_PENDING: 0,
  PROCESSING: 1,
  COMPLETED: 2,
  REJECTED: 2,
});

function sameScope(left: DeletionScope, right: DeletionScope): boolean {
  return left.companyId === right.companyId && left.principalId === right.principalId;
}

function parseBoundedJson<T>(raw: string, schema: z.ZodTypeAny): T {
  if (!raw || raw.length > MAX_STORED_VALUE_LENGTH) throw new Error('MOBILE_DELETION_AUTHORITY_CORRUPT');
  try {
    return schema.parse(JSON.parse(raw)) as T;
  } catch {
    throw new Error('MOBILE_DELETION_AUTHORITY_CORRUPT');
  }
}

function assertMonotonicReceipt(
  previous: DurableDeletionReceipt,
  next: DurableDeletionRequest,
): void {
  const current = previous.deletionRequest;
  if (next.deletionRequestId !== current.deletionRequestId
    || next.requestedAt !== current.requestedAt
    || next.legalAuditReferencesPreserved !== current.legalAuditReferencesPreserved
    || STATUS_RANK[next.status] < STATUS_RANK[current.status]
    || ((current.status === 'COMPLETED' || current.status === 'REJECTED') && next.status !== current.status)) {
    throw new Error('MOBILE_DELETION_STATUS_INVALID_TRANSITION');
  }
}

function parseScope(value: unknown): DeletionScope {
  return ScopeSchema.parse(value) as DeletionScope;
}

function parseIntent(value: unknown): DurableDeletionIntent {
  return IntentSchema.parse(value) as DurableDeletionIntent;
}

function parseReceipt(value: unknown): DurableDeletionReceipt {
  return ReceiptSchema.parse(value) as DurableDeletionReceipt;
}

function parseClosureMarker(value: unknown): DurableDeletionClosureMarker {
  return ClosureMarkerSchema.parse(value) as DurableDeletionClosureMarker;
}

function sameClosureMarker(
  left: DurableDeletionClosureMarker,
  right: DurableDeletionClosureMarker,
): boolean {
  return sameScope(left, right)
    && left.deletionRequestId === right.deletionRequestId
    && left.nonce === right.nonce
    && left.vaultSlot === right.vaultSlot;
}

function parseDeletionStatus(value: unknown): DurableDeletionRequest {
  const shared = MobileDeletionRequestStatusSchema.parse(value);
  return DeletionStatusSchema.parse(shared) as DurableDeletionRequest;
}

function parseCredential(value: unknown): DurablePrivacyStatusCredential {
  return CredentialSchema.parse(value) as DurablePrivacyStatusCredential;
}

export class DeletionReceiptStore {
  constructor(
    private readonly secrets: SecureSecretStore,
    private readonly wallNow: () => number = Date.now,
  ) {}

  private async names(scope: DeletionScope): Promise<{ authority: string; credential: string }> {
    const [authority, credential] = await Promise.all([
      scopedSecretName('DELETION_RECEIPT', scope.companyId, scope.principalId),
      scopedSecretName('PRIVACY_STATUS_TOKEN', scope.companyId, scope.principalId),
    ]);
    return { authority, credential };
  }

  private async quarantine(scope?: DeletionScope): Promise<void> {
    if (scope) {
      try {
        const names = await this.names(scope);
        await Promise.allSettled([
          this.secrets.remove(names.authority),
          this.secrets.remove(names.credential),
        ]);
      } catch { /* The global marker remains the fail-closed authority. */ }
    }
    await this.secrets.set(
      DELETION_QUARANTINE_KEY,
      JSON.stringify({ version: 1, quarantinedAt: new Date(this.wallNow()).toISOString() }),
      'DELETION_RECEIPT',
    );
    try { await this.secrets.remove(ACTIVE_DELETION_AUTHORITY_KEY); } catch { /* Marker wins on load. */ }
    try { await this.secrets.remove(ACTIVE_DELETION_CLOSURE_KEY); } catch { /* Quarantine remains authoritative. */ }
  }

  async beginIntent(
    scopeInput: DeletionScope,
    operationId: string,
    vaultSlot: string,
  ): Promise<DurableDeletionIntent> {
    const scope = parseScope(scopeInput);
    const intent = parseIntent({
      version: 1,
      kind: 'INTENT',
      ...scope,
      operationId,
      vaultSlot,
      createdAt: new Date(this.wallNow()).toISOString(),
    });
    const names = await this.names(scope);
    await this.secrets.set(names.authority, JSON.stringify(intent), 'DELETION_RECEIPT');
    await this.secrets.set(
      ACTIVE_DELETION_AUTHORITY_KEY,
      JSON.stringify({ version: 1, ...scope }),
      'DELETION_RECEIPT',
    );
    try { await this.secrets.remove(names.credential); } catch { /* No credential is valid for a new intent. */ }
    try { await this.secrets.remove(DELETION_QUARANTINE_KEY); } catch { /* A valid indexed intent is authoritative. */ }
    return Object.freeze(intent);
  }

  async accept(
    intent: DurableDeletionIntent,
    responseInput: unknown,
  ): Promise<Readonly<{ receipt: DurableDeletionReceipt; credentialPersisted: boolean }>> {
    const expectedIntent = parseIntent(intent);
    const response = MobileDeletionRequestCreateResponseSchema.parse(responseInput);
    const loaded = await this.load();
    if (loaded.state !== 'READY' || loaded.authority.kind !== 'INTENT'
      || loaded.authority.operationId !== expectedIntent.operationId
      || !sameScope(loaded.authority, expectedIntent)) {
      throw new Error('MOBILE_DELETION_INTENT_STALE');
    }
    const receipt = parseReceipt({
      version: 1,
      kind: 'RECEIPT',
      companyId: intent.companyId,
      principalId: intent.principalId,
      deletionRequest: {
        deletionRequestId: response.deletionRequestId,
        status: response.status,
        requestedAt: response.requestedAt,
        pseudonymizationComplete: response.pseudonymizationComplete,
        legalAuditReferencesPreserved: response.legalAuditReferencesPreserved,
      },
      vaultSlot: intent.vaultSlot,
      lastVerifiedAt: new Date(this.wallNow()).toISOString(),
      closureState: 'PENDING',
      closureMarker: null,
    });
    const names = await this.names(intent);
    // Receipt authority is committed first. A credential failure must never erase it.
    await this.secrets.set(names.authority, JSON.stringify(receipt), 'DELETION_RECEIPT');
    await this.secrets.set(
      ACTIVE_DELETION_AUTHORITY_KEY,
      JSON.stringify({ version: 1, companyId: intent.companyId, principalId: intent.principalId }),
      'DELETION_RECEIPT',
    );
    const bundle = parseCredential({
      version: 1,
      companyId: intent.companyId,
      principalId: intent.principalId,
      deletionRequestId: response.deletionRequestId,
      privacyStatusToken: response.privacyStatusToken,
      expiresAt: new Date(this.wallNow() + Math.min(
        response.expiresInSeconds,
        MAX_PRIVACY_CREDENTIAL_LIFETIME_SECONDS,
      ) * 1_000).toISOString(),
    });
    let credentialPersisted = false;
    try {
      await this.secrets.set(names.credential, JSON.stringify(bundle), 'PRIVACY_STATUS_TOKEN');
      credentialPersisted = true;
    } catch {
      credentialPersisted = false;
    }
    return Object.freeze({ receipt: Object.freeze(receipt), credentialPersisted });
  }

  async recoverIntent(
    intentInput: DurableDeletionIntent,
    statusInput: unknown,
  ): Promise<DurableDeletionReceipt> {
    const intent = parseIntent(intentInput);
    const status = parseDeletionStatus(statusInput);
    const loaded = await this.load();
    if (loaded.state !== 'READY' || loaded.authority.kind !== 'INTENT'
      || loaded.authority.operationId !== intent.operationId
      || !sameScope(loaded.authority, intent)) {
      throw new Error('MOBILE_DELETION_INTENT_STALE');
    }
    const receipt = parseReceipt({
      version: 1,
      kind: 'RECEIPT',
      companyId: intent.companyId,
      principalId: intent.principalId,
      deletionRequest: status,
      vaultSlot: intent.vaultSlot,
      lastVerifiedAt: new Date(this.wallNow()).toISOString(),
      closureState: 'PENDING',
      closureMarker: null,
    });
    const names = await this.names(intent);
    await this.secrets.set(names.authority, JSON.stringify(receipt), 'DELETION_RECEIPT');
    return Object.freeze(receipt);
  }

  async persistCredential(
    receiptInput: DurableDeletionReceipt,
    input: Readonly<{ privacyStatusToken: string; expiresInSeconds: number }>,
  ): Promise<DurablePrivacyStatusCredential> {
    const receipt = parseReceipt(receiptInput);
    const loaded = await this.load();
    if (loaded.state !== 'READY' || loaded.authority.kind !== 'RECEIPT'
      || !sameScope(loaded.authority, receipt)
      || loaded.authority.deletionRequest.deletionRequestId !== receipt.deletionRequest.deletionRequestId) {
      throw new Error('MOBILE_DELETION_RECEIPT_STALE');
    }
    const credential = parseCredential({
      version: 1,
      companyId: receipt.companyId,
      principalId: receipt.principalId,
      deletionRequestId: receipt.deletionRequest.deletionRequestId,
      privacyStatusToken: input.privacyStatusToken,
      expiresAt: new Date(this.wallNow() + Math.min(
        input.expiresInSeconds,
        MAX_PRIVACY_CREDENTIAL_LIFETIME_SECONDS,
      ) * 1_000).toISOString(),
    });
    const names = await this.names(receipt);
    await this.secrets.set(names.credential, JSON.stringify(credential), 'PRIVACY_STATUS_TOKEN');
    return Object.freeze(credential);
  }

  async clearIntent(intentInput: DurableDeletionIntent): Promise<void> {
    const intent = parseIntent(intentInput);
    const loaded = await this.load();
    if (loaded.state !== 'READY' || loaded.authority.kind !== 'INTENT'
      || loaded.authority.operationId !== intent.operationId
      || !sameScope(loaded.authority, intent)) return;
    const names = await this.names(intent);
    await Promise.all([
      this.secrets.remove(names.authority),
      this.secrets.remove(names.credential),
    ]);
    await this.secrets.remove(ACTIVE_DELETION_AUTHORITY_KEY);
  }

  async commitStatus(
    scopeInput: DeletionScope,
    statusInput: unknown,
  ): Promise<DurableDeletionReceipt> {
    const scope = parseScope(scopeInput);
    const status = parseDeletionStatus(statusInput);
    const loaded = await this.load();
    if (loaded.state !== 'READY' || loaded.authority.kind !== 'RECEIPT'
      || !sameScope(loaded.authority, scope)) {
      throw new Error('MOBILE_DELETION_RECEIPT_UNAVAILABLE');
    }
    try {
      assertMonotonicReceipt(loaded.authority, status);
    } catch (error) {
      await this.quarantine(scope);
      throw error;
    }
    const receipt = parseReceipt({
      ...loaded.authority,
      deletionRequest: status,
      lastVerifiedAt: new Date(this.wallNow()).toISOString(),
    });
    const names = await this.names(scope);
    await this.secrets.set(names.authority, JSON.stringify(receipt), 'DELETION_RECEIPT');
    return Object.freeze(receipt);
  }

  async armLocalClosure(
    receiptInput: DurableDeletionReceipt,
    nonce: string,
  ): Promise<DurableDeletionClosureMarker> {
    const receipt = parseReceipt(receiptInput);
    const loaded = await this.loadForScope({
      companyId: receipt.companyId,
      principalId: receipt.principalId,
    });
    if (loaded.state !== 'READY' || loaded.authority.kind !== 'RECEIPT'
      || loaded.authority.deletionRequest.deletionRequestId !== receipt.deletionRequest.deletionRequestId
      || !sameScope(loaded.authority, receipt)) {
      throw new Error('MOBILE_DELETION_RECEIPT_STALE');
    }
    assertMonotonicReceipt(loaded.authority, receipt.deletionRequest);
    const marker = loaded.authority.closureMarker ?? parseClosureMarker({
      version: 1,
      companyId: receipt.companyId,
      principalId: receipt.principalId,
      deletionRequestId: receipt.deletionRequest.deletionRequestId,
      nonce,
      vaultSlot: receipt.vaultSlot,
    });
    const armed = parseReceipt({ ...loaded.authority, closureMarker: marker });
    const names = await this.names(receipt);
    // The scoped receipt is authoritative before the global recovery pointer.
    await this.secrets.set(names.authority, JSON.stringify(armed), 'DELETION_RECEIPT');
    await this.secrets.set(ACTIVE_DELETION_CLOSURE_KEY, JSON.stringify(marker), 'DELETION_RECEIPT');
    return Object.freeze(marker);
  }

  async completeLocalClosure(
    markerInput: DurableDeletionClosureMarker,
  ): Promise<DurableDeletionReceipt> {
    const marker = parseClosureMarker(markerInput);
    const loaded = await this.loadForScope({
      companyId: marker.companyId,
      principalId: marker.principalId,
    });
    if (loaded.state !== 'READY' || loaded.authority.kind !== 'RECEIPT'
      || !loaded.authority.closureMarker
      || !sameClosureMarker(loaded.authority.closureMarker, marker)
      || loaded.authority.deletionRequest.deletionRequestId !== marker.deletionRequestId) {
      throw new Error('MOBILE_DELETION_CLOSURE_MARKER_STALE');
    }
    const completed = parseReceipt({ ...loaded.authority, closureState: 'COMPLETE' });
    const names = await this.names(marker);
    await this.secrets.set(names.authority, JSON.stringify(completed), 'DELETION_RECEIPT');
    return Object.freeze(completed);
  }

  async loadArmedLocalClosure(): Promise<DeletionClosureLoadResult> {
    const quarantined = await this.secrets.get(DELETION_QUARANTINE_KEY, 'DELETION_RECEIPT');
    if (quarantined) return Object.freeze({ state: 'QUARANTINED' });
    let marker: DurableDeletionClosureMarker;
    try {
      const raw = await this.secrets.get(ACTIVE_DELETION_CLOSURE_KEY, 'DELETION_RECEIPT');
      if (!raw) return Object.freeze({ state: 'NONE' });
      marker = parseBoundedJson<DurableDeletionClosureMarker>(raw, ClosureMarkerSchema);
      const loaded = await this.loadForScope({
        companyId: marker.companyId,
        principalId: marker.principalId,
      });
      if (loaded.state !== 'READY' || loaded.authority.kind !== 'RECEIPT'
        || !loaded.authority.closureMarker
        || !sameClosureMarker(loaded.authority.closureMarker, marker)
        || loaded.authority.deletionRequest.deletionRequestId !== marker.deletionRequestId) {
        throw new Error('MOBILE_DELETION_CLOSURE_MARKER_STALE');
      }
      return Object.freeze({
        state: 'READY',
        marker: Object.freeze(marker),
        receipt: loaded.authority,
        credential: loaded.credential,
      });
    } catch {
      await this.quarantine();
      return Object.freeze({ state: 'QUARANTINED' });
    }
  }

  async clearLocalClosure(markerInput: DurableDeletionClosureMarker): Promise<void> {
    const marker = parseClosureMarker(markerInput);
    const raw = await this.secrets.get(ACTIVE_DELETION_CLOSURE_KEY, 'DELETION_RECEIPT');
    if (!raw) return;
    let active: DurableDeletionClosureMarker;
    try {
      active = parseBoundedJson<DurableDeletionClosureMarker>(raw, ClosureMarkerSchema);
    } catch {
      await this.quarantine();
      throw new Error('MOBILE_DELETION_CLOSURE_MARKER_CORRUPT');
    }
    if (!sameClosureMarker(active, marker)) {
      await this.quarantine();
      throw new Error('MOBILE_DELETION_CLOSURE_MARKER_STALE');
    }
    await this.secrets.remove(ACTIVE_DELETION_CLOSURE_KEY);
  }

  async clearCredential(scopeInput?: DeletionScope): Promise<void> {
    const scope = scopeInput ? parseScope(scopeInput) : await this.loadScopeIndex();
    if (!scope) return;
    const names = await this.names(scope);
    await this.secrets.remove(names.credential);
  }

  private async loadScopeIndex(): Promise<DeletionScope | null> {
    const raw = await this.secrets.get(ACTIVE_DELETION_AUTHORITY_KEY, 'DELETION_RECEIPT');
    if (!raw) return null;
    return parseBoundedJson<DeletionScope>(raw, IndexSchema);
  }

  async loadForScope(expectedScopeInput: DeletionScope): Promise<DeletionAuthorityLoadResult> {
    const expectedScope = parseScope(expectedScopeInput);
    const quarantined = await this.secrets.get(DELETION_QUARANTINE_KEY, 'DELETION_RECEIPT');
    if (quarantined) return Object.freeze({ state: 'QUARANTINED' });
    let indexedScope: DeletionScope | null;
    try {
      indexedScope = await this.loadScopeIndex();
    } catch {
      await this.quarantine();
      return Object.freeze({ state: 'QUARANTINED' });
    }
    if (!indexedScope) return Object.freeze({ state: 'NONE' });
    if (!sameScope(indexedScope, expectedScope)) return Object.freeze({ state: 'SCOPE_MISMATCH' });
    return this.load();
  }

  async loadForVaultSlots(expectedSlotsInput: readonly string[]): Promise<DeletionAuthorityLoadResult> {
    const expectedSlots = z.array(z.string().uuid()).min(1).max(16).parse(expectedSlotsInput);
    const quarantined = await this.secrets.get(DELETION_QUARANTINE_KEY, 'DELETION_RECEIPT');
    if (quarantined) return Object.freeze({ state: 'QUARANTINED' });
    let indexedScope: DeletionScope | null = null;
    try {
      indexedScope = await this.loadScopeIndex();
      if (!indexedScope) return Object.freeze({ state: 'NONE' });
      const names = await this.names(indexedScope);
      const rawAuthority = await this.secrets.get(names.authority, 'DELETION_RECEIPT');
      if (!rawAuthority) throw new Error('MOBILE_DELETION_AUTHORITY_CORRUPT');
      const authority = parseBoundedJson<DurableDeletionAuthority>(rawAuthority, AuthoritySchema);
      if (!sameScope(indexedScope, authority)) throw new Error('MOBILE_DELETION_SCOPE_MISMATCH');
      if (!expectedSlots.includes(authority.vaultSlot)) {
        return Object.freeze({ state: 'SCOPE_MISMATCH' });
      }
      return this.loadForScope({
        companyId: indexedScope.companyId,
        principalId: indexedScope.principalId,
      });
    } catch {
      await this.quarantine(indexedScope ?? undefined);
      return Object.freeze({ state: 'QUARANTINED' });
    }
  }

  async load(): Promise<DeletionAuthorityLoadResult> {
    const quarantined = await this.secrets.get(DELETION_QUARANTINE_KEY, 'DELETION_RECEIPT');
    if (quarantined) return Object.freeze({ state: 'QUARANTINED' });
    let scope: DeletionScope | null = null;
    try {
      scope = await this.loadScopeIndex();
      if (!scope) return Object.freeze({ state: 'NONE' });
      const names = await this.names(scope);
      const rawAuthority = await this.secrets.get(names.authority, 'DELETION_RECEIPT');
      if (!rawAuthority) throw new Error('MOBILE_DELETION_AUTHORITY_CORRUPT');
      const authority = parseBoundedJson<DurableDeletionAuthority>(rawAuthority, AuthoritySchema);
      if (!sameScope(scope, authority)) throw new Error('MOBILE_DELETION_SCOPE_MISMATCH');
      const rawCredential = await this.secrets.get(names.credential, 'PRIVACY_STATUS_TOKEN');
      let credential: DurablePrivacyStatusCredential | null = null;
      if (rawCredential) {
        credential = parseBoundedJson<DurablePrivacyStatusCredential>(rawCredential, CredentialSchema);
        if (!sameScope(scope, credential)
          || authority.kind !== 'RECEIPT'
          || credential.deletionRequestId !== authority.deletionRequest.deletionRequestId) {
          throw new Error('MOBILE_DELETION_CREDENTIAL_SCOPE_MISMATCH');
        }
        if (Date.parse(credential.expiresAt) <= this.wallNow()) {
          await this.secrets.remove(names.credential);
          credential = null;
        }
      }
      return Object.freeze({ state: 'READY', authority: Object.freeze(authority), credential });
    } catch {
      await this.quarantine(scope ?? undefined);
      return Object.freeze({ state: 'QUARANTINED' });
    }
  }
}

export const deletionReceiptStoreKeys = Object.freeze({
  active: ACTIVE_DELETION_AUTHORITY_KEY,
  activeClosure: ACTIVE_DELETION_CLOSURE_KEY,
  quarantine: DELETION_QUARANTINE_KEY,
});
