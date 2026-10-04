import {
  MobileSyncRecoveryCommandResponseSchema,
  MobileSyncRecoveryCommandSchema,
  canonicalMobileJson,
  type CanonicalJsonValue,
  type MobileSyncRecoveryAction,
  type MobileSyncRecoveryCommand,
  type MobileSyncRecoveryCommandResponse,
} from '@neryth/shared/mobile';

import type { SqlDatabase } from '@/db/types';
import { computeCanonicalPayloadHash, computeUtf8Sha256 } from '@/security/deviceSigning';

export type SyncRecoveryScope = Readonly<{
  companyId: string;
  principalId: string;
  authzVersion: number;
  facilityId: string;
  deviceId: string;
}>;

export type DurableSyncRecoveryIntent = Readonly<{
  intentId: string;
  scope: SyncRecoveryScope;
  command: MobileSyncRecoveryCommand;
  commandHash: string;
  createdAt: string;
}>;

export type DurableSyncRecoveryReceipt = Readonly<{
  receiptHash: string;
  requestHash: string;
  responseHash: string;
  receivedAt: string;
  response: Readonly<MobileSyncRecoveryCommandResponse>;
}>;

export type SyncRecoveryJournalErrorCode =
  | 'RECOVERY_COMMAND_INVALID'
  | 'RECOVERY_IDEMPOTENCY_MISMATCH'
  | 'RECOVERY_INTENT_TERMINAL'
  | 'RECOVERY_JOURNAL_CORRUPT'
  | 'RECOVERY_RECEIPT_MISMATCH'
  | 'RECOVERY_RUNTIME_STALE'
  | 'RECOVERY_STORAGE_UNAVAILABLE'
  | 'RECOVERY_JOURNAL_UNAVAILABLE';

export class SyncRecoveryJournalError extends Error {
  constructor(readonly code: SyncRecoveryJournalErrorCode) {
    super(code);
    this.name = 'SyncRecoveryJournalError';
  }
}

type IntentRow = {
  intent_id: string;
  company_id: string;
  principal_id: string;
  authz_version: number;
  facility_id: string;
  device_id: string;
  operation_id: string;
  action: MobileSyncRecoveryAction;
  expected_state: MobileSyncRecoveryCommand['expectedState'];
  expected_base_version: string | null;
  idempotency_key: string;
  defer_until: string | null;
  command_json: string;
  command_hash: string;
  state: 'PENDING' | 'COMPLETED' | 'QUARANTINED';
  completion_receipt_hash: string | null;
  created_at: string;
};

type ReceiptRow = {
  receipt_hash: string;
  intent_id: string;
  company_id: string;
  principal_id: string;
  authz_version: number;
  facility_id: string;
  device_id: string;
  operation_id: string;
  action: MobileSyncRecoveryAction;
  outcome: MobileSyncRecoveryCommandResponse['outcome'];
  request_hash: string;
  response_hash: string;
  response_json: string;
  processed_at: string;
  received_at: string;
};

const INTENT_COLUMNS = `intent_id,company_id,principal_id,authz_version,facility_id,device_id,
  operation_id,action,expected_state,expected_base_version,idempotency_key,defer_until,
  command_json,command_hash,state,completion_receipt_hash,created_at`;
const RECEIPT_COLUMNS = `receipt_hash,intent_id,company_id,principal_id,authz_version,facility_id,
  device_id,operation_id,action,outcome,request_hash,response_hash,response_json,processed_at,received_at`;

function storageUnavailable(cause: unknown): boolean {
  const candidate = cause as { code?: unknown; message?: unknown } | null;
  return candidate?.code === 'SQLITE_FULL'
    || (typeof candidate?.message === 'string' && /database or disk is full|SQLITE_FULL/i.test(candidate.message));
}

function journalFailure(cause: unknown): never {
  if (cause instanceof SyncRecoveryJournalError) throw cause;
  throw new SyncRecoveryJournalError(storageUnavailable(cause)
    ? 'RECOVERY_STORAGE_UNAVAILABLE'
    : 'RECOVERY_JOURNAL_UNAVAILABLE');
}

function sameScope(left: SyncRecoveryScope, right: SyncRecoveryScope): boolean {
  return left.companyId === right.companyId
    && left.principalId === right.principalId
    && left.authzVersion === right.authzVersion
    && left.facilityId === right.facilityId
    && left.deviceId === right.deviceId;
}

function validateScope(scope: SyncRecoveryScope): void {
  if (!scope.companyId || !scope.principalId || !scope.facilityId || !scope.deviceId
    || !Number.isInteger(scope.authzVersion) || scope.authzVersion <= 0) {
    throw new SyncRecoveryJournalError('RECOVERY_COMMAND_INVALID');
  }
}

function parseCommand(value: unknown): MobileSyncRecoveryCommand {
  const parsed = MobileSyncRecoveryCommandSchema.safeParse(value);
  if (!parsed.success) throw new SyncRecoveryJournalError('RECOVERY_COMMAND_INVALID');
  return parsed.data;
}

function commandBody(command: MobileSyncRecoveryCommand): { json: string; hash: string } {
  const json = canonicalMobileJson(command as unknown as CanonicalJsonValue);
  return { json, hash: computeUtf8Sha256(json) };
}

function intentFromRow(row: IntentRow, expectedScope?: SyncRecoveryScope): DurableSyncRecoveryIntent {
  let decoded: unknown;
  try { decoded = JSON.parse(row.command_json); } catch {
    throw new SyncRecoveryJournalError('RECOVERY_JOURNAL_CORRUPT');
  }
  const command = parseCommand(decoded);
  const body = commandBody(command);
  const scope: SyncRecoveryScope = Object.freeze({
    companyId: row.company_id,
    principalId: row.principal_id,
    authzVersion: row.authz_version,
    facilityId: row.facility_id,
    deviceId: row.device_id,
  });
  if ((expectedScope && !sameScope(scope, expectedScope))
    || body.json !== row.command_json
    || body.hash !== row.command_hash
    || command.facilityId !== row.facility_id
    || command.operationId !== row.operation_id
    || command.action !== row.action
    || command.expectedState !== row.expected_state
    || command.expectedBaseVersion !== row.expected_base_version
    || command.idempotencyKey !== row.idempotency_key
    || (command.action === 'DEFER' ? command.deferUntil : null) !== row.defer_until) {
    throw new SyncRecoveryJournalError('RECOVERY_JOURNAL_CORRUPT');
  }
  return Object.freeze({
    intentId: row.intent_id,
    scope,
    command: Object.freeze({ ...command }),
    commandHash: row.command_hash,
    createdAt: row.created_at,
  });
}

function receiptIdentity(requestHash: string, response: MobileSyncRecoveryCommandResponse): string {
  return computeCanonicalPayloadHash({
    requestHash,
    response,
  } as unknown as CanonicalJsonValue);
}

function receiptFromRow(row: ReceiptRow, scope: SyncRecoveryScope): DurableSyncRecoveryReceipt {
  if (row.company_id !== scope.companyId || row.principal_id !== scope.principalId
    || row.authz_version !== scope.authzVersion || row.facility_id !== scope.facilityId
    || row.device_id !== scope.deviceId) {
    throw new SyncRecoveryJournalError('RECOVERY_JOURNAL_CORRUPT');
  }
  let decoded: unknown;
  try { decoded = JSON.parse(row.response_json); } catch {
    throw new SyncRecoveryJournalError('RECOVERY_JOURNAL_CORRUPT');
  }
  const parsed = MobileSyncRecoveryCommandResponseSchema.safeParse(decoded);
  if (!parsed.success) throw new SyncRecoveryJournalError('RECOVERY_JOURNAL_CORRUPT');
  const response = parsed.data;
  const responseJson = canonicalMobileJson(response as unknown as CanonicalJsonValue);
  const responseHash = computeUtf8Sha256(responseJson);
  if (responseJson !== row.response_json || responseHash !== row.response_hash
    || receiptIdentity(row.request_hash, response) !== row.receipt_hash
    || response.operationId !== row.operation_id || response.action !== row.action
    || response.outcome !== row.outcome || response.processedAt !== row.processed_at) {
    throw new SyncRecoveryJournalError('RECOVERY_JOURNAL_CORRUPT');
  }
  return Object.freeze({
    receiptHash: row.receipt_hash,
    requestHash: row.request_hash,
    responseHash: row.response_hash,
    receivedAt: row.received_at,
    response: Object.freeze({ ...response }),
  });
}

function assertRuntimeCurrent(check: (() => boolean) | undefined): void {
  if (check && !check()) throw new SyncRecoveryJournalError('RECOVERY_RUNTIME_STALE');
}

export async function acquireSyncRecoveryIntent(input: {
  database: SqlDatabase;
  scope: SyncRecoveryScope;
  command: MobileSyncRecoveryCommand;
  intentId: string;
  now: string;
  isRuntimeCurrent?: () => boolean;
}): Promise<DurableSyncRecoveryIntent> {
  validateScope(input.scope);
  const command = parseCommand(input.command);
  if (command.facilityId !== input.scope.facilityId) {
    throw new SyncRecoveryJournalError('RECOVERY_COMMAND_INVALID');
  }
  const body = commandBody(command);
  let durable: DurableSyncRecoveryIntent | null = null;
  let failure: SyncRecoveryJournalError | null = null;
  try {
    await input.database.withExclusiveTransactionAsync(async (transaction) => {
      assertRuntimeCurrent(input.isRuntimeCurrent);
      const active = await transaction.getFirstAsync<IntentRow>(
        `SELECT ${INTENT_COLUMNS} FROM sync_recovery_intent
         WHERE company_id=? AND principal_id=? AND authz_version=? AND facility_id=? AND device_id=?
           AND operation_id=? AND action=? AND expected_state=? AND expected_base_version IS ? AND state='PENDING'
         ORDER BY created_at,intent_id LIMIT 1`,
        input.scope.companyId, input.scope.principalId, input.scope.authzVersion,
        input.scope.facilityId, input.scope.deviceId, command.operationId, command.action,
        command.expectedState, command.expectedBaseVersion,
      );
      if (active) {
        try { durable = intentFromRow(active, input.scope); } catch {
          const quarantined = await transaction.runAsync(
            `UPDATE sync_recovery_intent SET state='QUARANTINED',quarantine_reason='RECOVERY_JOURNAL_CORRUPT',updated_at=?
             WHERE intent_id=? AND state='PENDING'`,
            input.now, active.intent_id,
          );
          if (quarantined.changes !== 1) throw new SyncRecoveryJournalError('RECOVERY_JOURNAL_CORRUPT');
          failure = new SyncRecoveryJournalError('RECOVERY_JOURNAL_CORRUPT');
        }
        return;
      }
      const reusedKey = await transaction.getFirstAsync<IntentRow>(
        `SELECT ${INTENT_COLUMNS} FROM sync_recovery_intent
         WHERE company_id=? AND principal_id=? AND device_id=? AND idempotency_key=?`,
        input.scope.companyId, input.scope.principalId, input.scope.deviceId, command.idempotencyKey,
      );
      if (reusedKey) {
        let existing: DurableSyncRecoveryIntent;
        try { existing = intentFromRow(reusedKey); } catch {
          throw new SyncRecoveryJournalError('RECOVERY_JOURNAL_CORRUPT');
        }
        if (existing.commandHash !== body.hash || !sameScope(existing.scope, input.scope)) {
          throw new SyncRecoveryJournalError('RECOVERY_IDEMPOTENCY_MISMATCH');
        }
        if (reusedKey.state !== 'PENDING') throw new SyncRecoveryJournalError('RECOVERY_INTENT_TERMINAL');
        durable = existing;
        return;
      }
      assertRuntimeCurrent(input.isRuntimeCurrent);
      const inserted = await transaction.runAsync(
        `INSERT INTO sync_recovery_intent(
          intent_id,company_id,principal_id,authz_version,facility_id,device_id,
          operation_id,action,expected_state,expected_base_version,idempotency_key,defer_until,
          command_json,command_hash,state,created_at,updated_at
        ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,'PENDING',?,?)`,
        input.intentId, input.scope.companyId, input.scope.principalId, input.scope.authzVersion,
        input.scope.facilityId, input.scope.deviceId, command.operationId, command.action,
        command.expectedState, command.expectedBaseVersion, command.idempotencyKey,
        command.action === 'DEFER' ? command.deferUntil : null,
        body.json, body.hash, input.now, input.now,
      );
      if (inserted.changes !== 1) throw new SyncRecoveryJournalError('RECOVERY_JOURNAL_UNAVAILABLE');
      const readback = await transaction.getFirstAsync<IntentRow>(
        `SELECT ${INTENT_COLUMNS} FROM sync_recovery_intent
         WHERE intent_id=? AND company_id=? AND principal_id=? AND authz_version=?
           AND facility_id=? AND device_id=? AND command_hash=? AND state='PENDING'`,
        input.intentId, input.scope.companyId, input.scope.principalId, input.scope.authzVersion,
        input.scope.facilityId, input.scope.deviceId, body.hash,
      );
      if (!readback) throw new SyncRecoveryJournalError('RECOVERY_JOURNAL_CORRUPT');
      durable = intentFromRow(readback, input.scope);
      assertRuntimeCurrent(input.isRuntimeCurrent);
    });
  } catch (cause) { journalFailure(cause); }
  if (failure) throw failure;
  if (!durable) throw new SyncRecoveryJournalError('RECOVERY_JOURNAL_UNAVAILABLE');
  return durable;
}

const EXPECTED_OUTCOME: Readonly<Record<MobileSyncRecoveryAction, MobileSyncRecoveryCommandResponse['outcome']>> = {
  RETRY: 'REQUEUED',
  DEFER: 'DEFERRED',
  CORRECT: 'CORRECTION_REQUIRED',
  OMIT: 'OMITTED',
};

export async function completeSyncRecoveryIntent(input: {
  database: SqlDatabase;
  scope: SyncRecoveryScope;
  intent: DurableSyncRecoveryIntent;
  response: MobileSyncRecoveryCommandResponse;
  receivedAt: string;
  isRuntimeCurrent?: () => boolean;
}): Promise<DurableSyncRecoveryReceipt> {
  validateScope(input.scope);
  if (!sameScope(input.scope, input.intent.scope)) {
    throw new SyncRecoveryJournalError('RECOVERY_RECEIPT_MISMATCH');
  }
  const parsed = MobileSyncRecoveryCommandResponseSchema.safeParse(input.response);
  if (!parsed.success) throw new SyncRecoveryJournalError('RECOVERY_RECEIPT_MISMATCH');
  const response = parsed.data;
  const command = input.intent.command;
  if (response.operationId !== command.operationId || response.action !== command.action
    || response.outcome !== EXPECTED_OUTCOME[command.action]
    || response.state !== command.expectedState
    || response.baseVersion !== command.expectedBaseVersion
    || response.terminal !== (command.action === 'OMIT')
    || (command.action === 'DEFER' && response.availableAt !== command.deferUntil)
    || (command.action === 'RETRY' && response.availableAt !== response.processedAt)) {
    throw new SyncRecoveryJournalError('RECOVERY_RECEIPT_MISMATCH');
  }
  const responseJson = canonicalMobileJson(response as unknown as CanonicalJsonValue);
  const responseHash = computeUtf8Sha256(responseJson);
  const receiptHash = receiptIdentity(input.intent.commandHash, response);
  let durable: DurableSyncRecoveryReceipt | null = null;
  try {
    await input.database.withExclusiveTransactionAsync(async (transaction) => {
      assertRuntimeCurrent(input.isRuntimeCurrent);
      const current = await transaction.getFirstAsync<IntentRow>(
        `SELECT ${INTENT_COLUMNS} FROM sync_recovery_intent
         WHERE intent_id=? AND company_id=? AND principal_id=? AND authz_version=?
           AND facility_id=? AND device_id=? AND command_hash=?`,
        input.intent.intentId, input.scope.companyId, input.scope.principalId, input.scope.authzVersion,
        input.scope.facilityId, input.scope.deviceId, input.intent.commandHash,
      );
      if (!current) throw new SyncRecoveryJournalError('RECOVERY_RECEIPT_MISMATCH');
      intentFromRow(current, input.scope);
      if (current.state === 'COMPLETED') {
        const existing = await transaction.getFirstAsync<ReceiptRow>(
          `SELECT ${RECEIPT_COLUMNS} FROM sync_recovery_receipt WHERE intent_id=?`,
          current.intent_id,
        );
        if (!existing || existing.receipt_hash !== receiptHash) {
          throw new SyncRecoveryJournalError('RECOVERY_RECEIPT_MISMATCH');
        }
        durable = receiptFromRow(existing, input.scope);
        return;
      }
      if (current.state !== 'PENDING') throw new SyncRecoveryJournalError('RECOVERY_RECEIPT_MISMATCH');
      const inserted = await transaction.runAsync(
        `INSERT INTO sync_recovery_receipt(
          receipt_hash,intent_id,company_id,principal_id,authz_version,facility_id,device_id,
          operation_id,action,outcome,request_hash,response_hash,response_json,processed_at,received_at
        ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        receiptHash, current.intent_id, input.scope.companyId, input.scope.principalId,
        input.scope.authzVersion, input.scope.facilityId, input.scope.deviceId,
        response.operationId, response.action, response.outcome, input.intent.commandHash,
        responseHash, responseJson, response.processedAt, input.receivedAt,
      );
      if (inserted.changes !== 1) throw new SyncRecoveryJournalError('RECOVERY_JOURNAL_UNAVAILABLE');
      assertRuntimeCurrent(input.isRuntimeCurrent);
      const completed = await transaction.runAsync(
        `UPDATE sync_recovery_intent
         SET state='COMPLETED',completion_receipt_hash=?,completed_at=?,updated_at=?
         WHERE intent_id=? AND company_id=? AND principal_id=? AND authz_version=?
           AND facility_id=? AND device_id=? AND command_hash=? AND state='PENDING'`,
        receiptHash, input.receivedAt, input.receivedAt, current.intent_id,
        input.scope.companyId, input.scope.principalId, input.scope.authzVersion,
        input.scope.facilityId, input.scope.deviceId, input.intent.commandHash,
      );
      if (completed.changes !== 1) throw new SyncRecoveryJournalError('RECOVERY_RECEIPT_MISMATCH');
      const readback = await transaction.getFirstAsync<ReceiptRow>(
        `SELECT ${RECEIPT_COLUMNS} FROM sync_recovery_receipt WHERE receipt_hash=? AND intent_id=?`,
        receiptHash, current.intent_id,
      );
      if (!readback) throw new SyncRecoveryJournalError('RECOVERY_JOURNAL_CORRUPT');
      durable = receiptFromRow(readback, input.scope);
      assertRuntimeCurrent(input.isRuntimeCurrent);
    });
  } catch (cause) { journalFailure(cause); }
  if (!durable) throw new SyncRecoveryJournalError('RECOVERY_JOURNAL_UNAVAILABLE');
  return durable;
}

export async function listSyncRecoveryReceipts(
  database: SqlDatabase,
  scope: SyncRecoveryScope,
): Promise<readonly DurableSyncRecoveryReceipt[]> {
  validateScope(scope);
  try {
    const rows = await database.getAllAsync<ReceiptRow>(
      `SELECT ${RECEIPT_COLUMNS} FROM sync_recovery_receipt
       WHERE company_id=? AND principal_id=? AND authz_version=? AND facility_id=? AND device_id=?
       ORDER BY received_at DESC,receipt_hash DESC`,
      scope.companyId, scope.principalId, scope.authzVersion, scope.facilityId, scope.deviceId,
    );
    return Object.freeze(rows.map((row) => receiptFromRow(row, scope)));
  } catch (cause) { journalFailure(cause); }
}

export async function executeDurableSyncRecovery(input: {
  database: SqlDatabase;
  scope: SyncRecoveryScope;
  candidateCommand: MobileSyncRecoveryCommand;
  intentId: string;
  now: () => string;
  isRuntimeCurrent?: () => boolean;
  dispatch(command: MobileSyncRecoveryCommand): Promise<MobileSyncRecoveryCommandResponse>;
}): Promise<DurableSyncRecoveryReceipt> {
  const intent = await acquireSyncRecoveryIntent({
    database: input.database,
    scope: input.scope,
    command: input.candidateCommand,
    intentId: input.intentId,
    now: input.now(),
    ...(input.isRuntimeCurrent ? { isRuntimeCurrent: input.isRuntimeCurrent } : {}),
  });
  assertRuntimeCurrent(input.isRuntimeCurrent);
  const response = await input.dispatch(intent.command);
  assertRuntimeCurrent(input.isRuntimeCurrent);
  return completeSyncRecoveryIntent({
    database: input.database,
    scope: input.scope,
    intent,
    response,
    receivedAt: input.now(),
    ...(input.isRuntimeCurrent ? { isRuntimeCurrent: input.isRuntimeCurrent } : {}),
  });
}
