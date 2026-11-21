import type { SqlDatabase } from '@/db/types';

const STALE_RUNTIME = 'MOBILE_RUNTIME_GENERATION_STALE';
const SCOPE_INVALID = 'MOBILE_TERMINAL_WORK_RECEIPT_SCOPE_INVALID';
const TIME_INVALID = 'MOBILE_TERMINAL_WORK_RECEIPT_TIME_INVALID';
const BINDING_INVALID = 'MOBILE_TERMINAL_WORK_RECEIPT_BINDING_INVALID';
const PERSISTENCE_FAILED = 'MOBILE_TERMINAL_WORK_RECEIPT_PERSISTENCE_FAILED';
const READ_FAILED = 'MOBILE_TERMINAL_WORK_RECEIPT_READ_FAILED';

export type TerminalWorkReceiptScope = Readonly<{
  companyId: string;
  principalId: string;
  authzVersion: number;
  authorizationRevision: string;
  facilityId: string;
}>;

/**
 * This is the producer-owned binding captured from the validated final draft.
 * It is deliberately separate from APPLIED operation truth: the terminal
 * projection is only visible after the immutable journal proves completion.
 */
export type TerminalWorkReceiptBinding = Readonly<{
  localId: string;
  workOrderId: string;
  correctionForOperationId: string | null;
}>;

export type TerminalWorkReceipt = Readonly<TerminalWorkReceiptScope & TerminalWorkReceiptBinding & {
  batchId: string;
  schemaVersion: number;
  createdAt: string;
}>;

export type TerminalWorkReceiptLoad = Readonly<{
  receipt: TerminalWorkReceipt | null;
  /** A current-scope binding exists but cannot be safely projected. */
  bindingRequired: boolean;
}>;

type ReceiptScopeInput = Readonly<{
  database: SqlDatabase;
  scope: TerminalWorkReceiptScope;
  isCurrent?: () => boolean;
  wallNow?: () => number;
}>;

export type TerminalWorkReceiptBindingInput = ReceiptScopeInput & TerminalWorkReceiptBinding & Readonly<{
  batchId: string;
  schemaVersion?: number;
  createdAt: string;
}>;

export type TerminalWorkReceiptRetirementInput = Readonly<{
  scope: TerminalWorkReceiptScope;
  batchId: string;
  localId: string;
  workOrderId: string;
  correctionForOperationId: string | null;
  schemaVersion?: number;
  isCurrent?: () => boolean;
  wallNow?: () => number;
}>;

type ReceiptRow = Readonly<{
  company_id: string;
  principal_id: string;
  authz_version: number;
  authorization_revision: string;
  facility_id: string;
  local_id: string;
  work_order_id: string;
  correction_for_operation_id: string | null;
  batch_id: string;
  schema_version: number;
  created_at: string;
}>;

type BatchScopeRow = Readonly<{
  company_id: string;
  principal_id: string;
  authz_version: number | null;
  facility_id: string;
  authorization_revision: string | null;
  operation_count: number;
  runtime_state: string | null;
  convergence_state: string | null;
}>;

type JournalOperationRow = Readonly<{
  op_id: string;
  company_id: string;
  principal_id: string;
  authz_version: number;
  facility_id: string;
  schema_version: number;
  operation_type: string;
  entity_type: string;
  entity_id: string;
  correction_for_operation_id: string | null;
  status: string | null;
}>;

type StageWorkRow = Readonly<{
  local_id: string;
  payload_json: string;
}>;

function nonEmpty(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function assertScope(scope: TerminalWorkReceiptScope): void {
  if (!scope || typeof scope !== 'object'
    || !nonEmpty(scope.companyId)
    || !nonEmpty(scope.principalId)
    || !nonEmpty(scope.facilityId)
    || !nonEmpty(scope.authorizationRevision)
    || !Number.isSafeInteger(scope.authzVersion)
    || scope.authzVersion <= 0) {
    throw new Error(SCOPE_INVALID);
  }
}

function isCanonicalTimestamp(value: unknown): value is string {
  if (typeof value !== 'string' || value.length !== 24
    || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)) return false;
  const parsed = new Date(value);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString() === value;
}

function assertCurrent(isCurrent: (() => boolean) | undefined): void {
  if (isCurrent && !isCurrent()) throw new Error(STALE_RUNTIME);
}

function isKnownReceiptError(error: unknown): boolean {
  return error instanceof Error
    && (error.message === STALE_RUNTIME || error.message.startsWith('MOBILE_TERMINAL_WORK_RECEIPT_'));
}

export function isTerminalWorkReceiptFailure(error: unknown): boolean {
  return error instanceof Error
    && error.message.startsWith('MOBILE_TERMINAL_WORK_RECEIPT_');
}

function currentWallNow(input: { wallNow?: () => number }): number {
  const value = input.wallNow?.() ?? Date.now();
  if (!Number.isFinite(value)) throw new Error(TIME_INVALID);
  return value;
}

function assertBindingInput(input: TerminalWorkReceiptBindingInput): number {
  assertScope(input.scope);
  if (!nonEmpty(input.batchId) || !nonEmpty(input.localId) || !nonEmpty(input.workOrderId)
    || (input.correctionForOperationId !== null && !nonEmpty(input.correctionForOperationId))) {
    throw new Error(BINDING_INVALID);
  }
  const schemaVersion = input.schemaVersion ?? 1;
  if (schemaVersion !== 1 || !isCanonicalTimestamp(input.createdAt)) throw new Error(BINDING_INVALID);
  const wallNow = currentWallNow(input);
  if (Date.parse(input.createdAt) > wallNow) throw new Error(TIME_INVALID);
  assertCurrent(input.isCurrent);
  return schemaVersion;
}

function exactRow(
  row: ReceiptRow | null | undefined,
  input: TerminalWorkReceiptBindingInput,
  wallNow: number,
): boolean {
  return row !== null && typeof row === 'object'
    && row.company_id === input.scope.companyId
    && row.principal_id === input.scope.principalId
    && row.authz_version === input.scope.authzVersion
    && row.authorization_revision === input.scope.authorizationRevision
    && row.facility_id === input.scope.facilityId
    && row.local_id === input.localId
    && row.work_order_id === input.workOrderId
    && row.correction_for_operation_id === input.correctionForOperationId
    && row.batch_id === input.batchId
    && row.schema_version === (input.schemaVersion ?? 1)
    && isCanonicalTimestamp(row.created_at)
    && Date.parse(row.created_at) <= wallNow;
}

function exactScopeValues(scope: TerminalWorkReceiptScope): readonly (string | number)[] {
  return [scope.companyId, scope.principalId, scope.authzVersion, scope.facilityId];
}

function toReceipt(row: ReceiptRow): TerminalWorkReceipt {
  return Object.freeze({
    companyId: row.company_id,
    principalId: row.principal_id,
    authzVersion: row.authz_version,
    authorizationRevision: row.authorization_revision,
    facilityId: row.facility_id,
    localId: row.local_id,
    workOrderId: row.work_order_id,
    correctionForOperationId: row.correction_for_operation_id,
    batchId: row.batch_id,
    schemaVersion: row.schema_version,
    createdAt: row.created_at,
  });
}

function sameReceipt(left: ReceiptRow | null | undefined, right: TerminalWorkReceipt): boolean {
  return left !== null && left !== undefined
    && left.company_id === right.companyId
    && left.principal_id === right.principalId
    && left.authz_version === right.authzVersion
    && left.authorization_revision === right.authorizationRevision
    && left.facility_id === right.facilityId
    && left.local_id === right.localId
    && left.work_order_id === right.workOrderId
    && left.correction_for_operation_id === right.correctionForOperationId
    && left.batch_id === right.batchId
    && left.schema_version === right.schemaVersion
    && left.created_at === right.createdAt;
}

async function loadBatchScope(database: SqlDatabase, input: {
  batchId: string;
  isCurrent?: () => boolean;
}): Promise<BatchScopeRow | null> {
  const row = await database.getFirstAsync<BatchScopeRow>(
    `SELECT b.company_id,b.principal_id,b.authz_version,b.facility_id,b.authorization_revision,
        b.operation_count,r.state AS runtime_state,c.state AS convergence_state
     FROM sync_batch b
     LEFT JOIN sync_batch_runtime r ON r.batch_id=b.batch_id
     LEFT JOIN sync_change_convergence c ON c.batch_id=b.batch_id
     WHERE b.batch_id=?`,
    input.batchId,
  );
  assertCurrent(input.isCurrent);
  return row;
}

async function loadJournalOperations(database: SqlDatabase, input: {
  batchId: string;
  isCurrent?: () => boolean;
}): Promise<JournalOperationRow[]> {
  const rows = await database.getAllAsync<JournalOperationRow>(
    `SELECT e.op_id,e.company_id,e.principal_id,e.authz_version,e.facility_id,
        e.schema_version,e.operation_type,e.entity_type,e.entity_id,
        e.correction_for_operation_id,s.state AS status
     FROM operation_envelope e
     LEFT JOIN operation_status s ON s.op_id=e.op_id
     WHERE e.batch_id=? ORDER BY e.op_id ASC LIMIT 50`,
    input.batchId,
  );
  assertCurrent(input.isCurrent);
  return rows;
}

function assertBatchScope(
  batch: BatchScopeRow | null,
  input: TerminalWorkReceiptBindingInput,
): asserts batch is BatchScopeRow {
  if (!batch
    || batch.company_id !== input.scope.companyId
    || batch.principal_id !== input.scope.principalId
    || batch.authz_version !== input.scope.authzVersion
    || batch.facility_id !== input.scope.facilityId
    || batch.authorization_revision !== input.scope.authorizationRevision
    || !Number.isSafeInteger(batch.operation_count)
    || batch.operation_count < 1
    || batch.operation_count > 50) {
    throw new Error(BINDING_INVALID);
  }
}

type ReceiptProjectionState = 'PENDING' | 'TERMINAL' | 'BLOCKED' | 'INVALID';

function receiptProjectionState(batch: BatchScopeRow): ReceiptProjectionState {
  // A binding is sealed before the remote receipt and convergence state exist.
  // Treat valid in-flight states as informationally absent; they must not
  // block a retry or become authority-bearing UI state. A missing runtime row
  // is not one of those states: sealing writes it in the same transaction.
  if (['QUARANTINED', 'FROZEN'].includes(batch.runtime_state ?? '')) return 'BLOCKED';
  if (['QUEUED', 'ACCEPTED', 'RETRYABLE'].includes(batch.runtime_state ?? '')
    && batch.convergence_state === null) return 'PENDING';
  if (batch.runtime_state === 'TERMINAL' && batch.convergence_state === 'PENDING') return 'PENDING';
  if (batch.runtime_state === 'TERMINAL' && batch.convergence_state === 'NEEDS_ACTION') return 'BLOCKED';
  if (batch.runtime_state === 'TERMINAL' && batch.convergence_state === 'CONVERGED') return 'TERMINAL';
  return 'INVALID';
}

function assertJournalScope(
  batch: BatchScopeRow,
  operations: readonly JournalOperationRow[],
  input: TerminalWorkReceiptBindingInput,
  requireApplied: boolean,
): void {
  if (operations.length !== batch.operation_count) throw new Error(BINDING_INVALID);
  if (operations.some((operation) => (
    operation.company_id !== input.scope.companyId
      || operation.principal_id !== input.scope.principalId
      || operation.authz_version !== input.scope.authzVersion
      || operation.facility_id !== input.scope.facilityId
      || operation.schema_version !== (input.schemaVersion ?? 1)
      || operation.status === null
      || (requireApplied && operation.status !== 'APPLIED')
  ))) throw new Error(BINDING_INVALID);
}

async function loadCorrectionSource(
  database: SqlDatabase,
  input: TerminalWorkReceiptBindingInput,
): Promise<JournalOperationRow | null> {
  if (input.correctionForOperationId === null) return null;
  const source = await database.getFirstAsync<JournalOperationRow>(
    `SELECT e.op_id,e.company_id,e.principal_id,e.authz_version,e.facility_id,
        e.schema_version,e.operation_type,e.entity_type,e.entity_id,
        e.correction_for_operation_id,s.state AS status
     FROM operation_envelope e
     LEFT JOIN operation_status s ON s.op_id=e.op_id
     WHERE e.op_id=? AND e.company_id=? AND e.principal_id=? AND e.authz_version=? AND e.facility_id=?`,
    input.correctionForOperationId,
    ...exactScopeValues(input.scope),
  );
  assertCurrent(input.isCurrent);
  if (!source || !['CONFLICT', 'REJECTED'].includes(source.status ?? '')
    || source.correction_for_operation_id !== null) {
    throw new Error(BINDING_INVALID);
  }
  return source;
}

async function assertTerminalOperation(
  database: SqlDatabase,
  operations: readonly JournalOperationRow[],
  input: TerminalWorkReceiptBindingInput,
): Promise<JournalOperationRow> {
  const candidates = input.correctionForOperationId === null
    ? operations.filter((operation) => operation.correction_for_operation_id === null
      && operation.operation_type === 'WORK_ORDER_COMPLETION_SUBMIT'
      && operation.entity_type === 'WorkOrder'
      && operation.entity_id === input.workOrderId)
    : operations.filter((operation) => operation.correction_for_operation_id === input.correctionForOperationId);
  if (candidates.length !== 1) throw new Error(BINDING_INVALID);
  const terminal = candidates[0]!;
  if (input.correctionForOperationId !== null) {
    const source = await loadCorrectionSource(database, input);
    if (!source || source.operation_type !== terminal.operation_type
      || source.entity_type !== terminal.entity_type || source.entity_id !== terminal.entity_id) {
      throw new Error(BINDING_INVALID);
    }
  }
  return terminal;
}

async function loadStageWork(
  database: SqlDatabase,
  input: TerminalWorkReceiptBindingInput,
): Promise<void> {
  const rows = await database.getAllAsync<StageWorkRow>(
    `SELECT s.local_id,w.payload_json
     FROM work_submission_stage s
     JOIN work_item w
       ON w.company_id=s.company_id AND w.principal_id=s.principal_id
      AND w.authz_version=s.authz_version AND w.facility_id=s.facility_id
      AND w.local_id=s.local_id
     WHERE s.batch_id=? AND s.company_id=? AND s.principal_id=? AND s.authz_version=?
       AND s.facility_id=? AND s.local_id=? AND s.state IN ('SEALED','APPLIED')
       AND json_valid(w.payload_json)=1
     ORDER BY s.stage_index ASC LIMIT 2`,
    input.batchId,
    ...exactScopeValues(input.scope),
    input.localId,
  );
  assertCurrent(input.isCurrent);
  if (rows.length !== 1 || rows[0]!.local_id !== input.localId) throw new Error(BINDING_INVALID);
  try {
    const payload = JSON.parse(rows[0]!.payload_json) as { localId?: unknown; workOrderId?: unknown };
    if (payload.localId !== input.localId || payload.workOrderId !== input.workOrderId) {
      throw new Error(BINDING_INVALID);
    }
  } catch (error) {
    if (error instanceof Error && error.message === BINDING_INVALID) throw error;
    throw new Error(BINDING_INVALID);
  }
}

async function assertProducerWorkItem(
  database: SqlDatabase,
  input: TerminalWorkReceiptBindingInput,
): Promise<void> {
  const row = await database.getFirstAsync<{ payload_json: string }>(
    `SELECT payload_json FROM work_item
     WHERE company_id=? AND principal_id=? AND authz_version=? AND facility_id=? AND local_id=?
       AND json_valid(payload_json)=1`,
    input.scope.companyId,
    input.scope.principalId,
    input.scope.authzVersion,
    input.scope.facilityId,
    input.localId,
  );
  assertCurrent(input.isCurrent);
  if (!row) throw new Error(BINDING_INVALID);
  try {
    const payload = JSON.parse(row.payload_json) as { localId?: unknown; workOrderId?: unknown };
    if (payload.localId !== input.localId || payload.workOrderId !== input.workOrderId) {
      throw new Error(BINDING_INVALID);
    }
  } catch (error) {
    if (error instanceof Error && error.message === BINDING_INVALID) throw error;
    throw new Error(BINDING_INVALID);
  }
}

function expectedReceipt(input: TerminalWorkReceiptBindingInput, schemaVersion: number): TerminalWorkReceipt {
  return Object.freeze({
    companyId: input.scope.companyId,
    principalId: input.scope.principalId,
    authzVersion: input.scope.authzVersion,
    authorizationRevision: input.scope.authorizationRevision,
    facilityId: input.scope.facilityId,
    localId: input.localId,
    workOrderId: input.workOrderId,
    correctionForOperationId: input.correctionForOperationId,
    batchId: input.batchId,
    schemaVersion,
    createdAt: input.createdAt,
  });
}

async function insertAndReadback(
  transaction: SqlDatabase,
  input: TerminalWorkReceiptBindingInput,
  schemaVersion: number,
  wallNow: number,
): Promise<TerminalWorkReceipt> {
  const expected = expectedReceipt(input, schemaVersion);
  const existing = await transaction.getFirstAsync<ReceiptRow>(
    `SELECT company_id,principal_id,authz_version,authorization_revision,facility_id,
        local_id,work_order_id,correction_for_operation_id,batch_id,schema_version,created_at
     FROM terminal_work_receipt WHERE batch_id=? LIMIT 1`,
    input.batchId,
  );
  assertCurrent(input.isCurrent);
  if (existing) {
    if (!sameReceipt(existing, expected) || !exactRow(existing, input, wallNow)) {
      throw new Error(BINDING_INVALID);
    }
    return toReceipt(existing);
  }
  await transaction.runAsync(
    `INSERT INTO terminal_work_receipt(
       company_id,principal_id,authz_version,authorization_revision,facility_id,
       local_id,work_order_id,correction_for_operation_id,batch_id,schema_version,created_at
     ) VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
    input.scope.companyId,
    input.scope.principalId,
    input.scope.authzVersion,
    input.scope.authorizationRevision,
    input.scope.facilityId,
    input.localId,
    input.workOrderId,
    input.correctionForOperationId,
    input.batchId,
    schemaVersion,
    input.createdAt,
  );
  assertCurrent(input.isCurrent);
  const persisted = await transaction.getFirstAsync<ReceiptRow>(
    `SELECT company_id,principal_id,authz_version,authorization_revision,facility_id,
        local_id,work_order_id,correction_for_operation_id,batch_id,schema_version,created_at
     FROM terminal_work_receipt WHERE batch_id=? LIMIT 1`,
    input.batchId,
  );
  assertCurrent(input.isCurrent);
  if (!sameReceipt(persisted, expected) || !exactRow(persisted, input, wallNow)) {
    throw new Error(PERSISTENCE_FAILED);
  }
  return toReceipt(persisted!);
}

/**
 * Captures a final draft's binding in the same transaction that seals its
 * operation journal. The operation statuses are still QUEUED here; APPLIED
 * truth is intentionally checked later by the terminal loader.
 */
export async function persistTerminalWorkReceiptBindingInTransaction(
  transaction: SqlDatabase,
  input: Omit<TerminalWorkReceiptBindingInput, 'database'>,
): Promise<TerminalWorkReceipt> {
  const normalized = { ...input, database: transaction };
  const schemaVersion = assertBindingInput(normalized);
  const wallNow = currentWallNow(input);
  const batch = await loadBatchScope(transaction, input);
  assertBatchScope(batch, normalized);
  await assertProducerWorkItem(transaction, normalized);
  const operations = await loadJournalOperations(transaction, input);
  assertJournalScope(batch, operations, normalized, false);
  await assertTerminalOperation(transaction, operations, normalized);
  assertCurrent(input.isCurrent);
  return insertAndReadback(transaction, normalized, schemaVersion, wallNow);
}

/**
 * Verifies the immutable final binding before a local work row is retired.
 * Recovery must never manufacture a missing receipt at this late stage: the
 * binding has to have been committed with the final batch seal already. The
 * boolean is true only when the proven terminal operation completes the work
 * order; legacy non-completion correction receipts remain visible.
 */
export async function assertTerminalWorkReceiptBindingInTransaction(
  transaction: SqlDatabase,
  input: TerminalWorkReceiptRetirementInput,
): Promise<boolean> {
  assertScope(input.scope);
  const schemaVersion = input.schemaVersion ?? 1;
  if (!nonEmpty(input.batchId) || !nonEmpty(input.localId) || !nonEmpty(input.workOrderId)
    || (input.correctionForOperationId !== null && !nonEmpty(input.correctionForOperationId))
    || schemaVersion !== 1) {
    throw new Error(BINDING_INVALID);
  }
  const wallNow = currentWallNow(input);
  assertCurrent(input.isCurrent);
  const row = await transaction.getFirstAsync<ReceiptRow>(
    `SELECT company_id,principal_id,authz_version,authorization_revision,facility_id,
        local_id,work_order_id,correction_for_operation_id,batch_id,schema_version,created_at
     FROM terminal_work_receipt WHERE batch_id=? LIMIT 1`,
    input.batchId,
  );
  assertCurrent(input.isCurrent);
  if (!row) throw new Error(BINDING_INVALID);
  const bindingInput: TerminalWorkReceiptBindingInput = {
    database: transaction,
    scope: input.scope,
    batchId: input.batchId,
    localId: input.localId,
    workOrderId: input.workOrderId,
    correctionForOperationId: input.correctionForOperationId,
    schemaVersion,
    createdAt: row.created_at,
    ...(input.isCurrent ? { isCurrent: input.isCurrent } : {}),
    ...(input.wallNow ? { wallNow: input.wallNow } : {}),
  };
  if (!sameReceipt(row, expectedReceipt(bindingInput, schemaVersion))
    || !exactRow(row, bindingInput, wallNow)) {
    throw new Error(BINDING_INVALID);
  }
  const batch = await loadBatchScope(transaction, {
    batchId: input.batchId,
    ...(input.isCurrent ? { isCurrent: input.isCurrent } : {}),
  });
  assertBatchScope(batch, bindingInput);
  if (batch.runtime_state !== 'TERMINAL' || batch.convergence_state !== 'CONVERGED') {
    throw new Error(BINDING_INVALID);
  }
  const operations = await loadJournalOperations(transaction, {
    batchId: input.batchId,
    ...(input.isCurrent ? { isCurrent: input.isCurrent } : {}),
  });
  assertJournalScope(batch, operations, bindingInput, true);
  const terminal = await assertTerminalOperation(transaction, operations, bindingInput);
  await assertProducerWorkItem(transaction, bindingInput);
  assertCurrent(input.isCurrent);
  return terminal.operation_type === 'WORK_ORDER_COMPLETION_SUBMIT'
    && terminal.entity_type === 'WorkOrder'
    && terminal.entity_id === input.workOrderId;
}

/**
 * Validates an already terminal/converged batch. This remains exported for
 * recovery/tests, while normal production sealing has already persisted the
 * immutable binding above.
 */
export async function bindTerminalWorkReceiptInTransaction(
  transaction: SqlDatabase,
  input: Omit<TerminalWorkReceiptBindingInput, 'database'>,
): Promise<TerminalWorkReceipt | null> {
  const normalized = { ...input, database: transaction };
  const schemaVersion = assertBindingInput(normalized);
  const wallNow = currentWallNow(input);
  const batch = await loadBatchScope(transaction, input);
  if (!batch) return null;
  assertBatchScope(batch, normalized);
  if (batch.runtime_state !== 'TERMINAL' || batch.convergence_state !== 'CONVERGED') {
    throw new Error(BINDING_INVALID);
  }
  const operations = await loadJournalOperations(transaction, input);
  assertJournalScope(batch, operations, normalized, true);
  await assertTerminalOperation(transaction, operations, normalized);
  await loadStageWork(transaction, normalized);
  assertCurrent(input.isCurrent);
  return insertAndReadback(transaction, normalized, schemaVersion, wallNow);
}

export async function bindTerminalWorkReceipt(
  input: TerminalWorkReceiptBindingInput,
): Promise<TerminalWorkReceipt | null> {
  assertBindingInput(input);
  try {
    let result: TerminalWorkReceipt | null = null;
    await input.database.withExclusiveTransactionAsync(async (transaction) => {
      result = await bindTerminalWorkReceiptInTransaction(transaction, input);
    });
    assertCurrent(input.isCurrent);
    return result;
  } catch (error) {
    if (isKnownReceiptError(error)) throw error;
    throw new Error(PERSISTENCE_FAILED);
  }
}

async function loadExactReceiptRow(input: ReceiptScopeInput): Promise<ReceiptRow | null> {
  const row = await input.database.getFirstAsync<ReceiptRow>(
    `SELECT company_id,principal_id,authz_version,authorization_revision,facility_id,
        local_id,work_order_id,correction_for_operation_id,batch_id,schema_version,created_at
     FROM terminal_work_receipt
     WHERE company_id=? AND principal_id=? AND authz_version=? AND authorization_revision=?
       AND facility_id=?
     ORDER BY created_at DESC,batch_id DESC LIMIT 1`,
    input.scope.companyId,
    input.scope.principalId,
    input.scope.authzVersion,
    input.scope.authorizationRevision,
    input.scope.facilityId,
  );
  assertCurrent(input.isCurrent);
  return row;
}

/**
 * Reads one indexed current-scope binding, then validates only that batch's
 * bounded journal. There is no historical batch scan and no mutable work/stage
 * dependency; absent/legacy bindings are informationally absent.
 */
export async function loadTerminalWorkReceipt(input: ReceiptScopeInput): Promise<TerminalWorkReceiptLoad> {
  assertScope(input.scope);
  assertCurrent(input.isCurrent);
  const wallNow = currentWallNow(input);
  let result: TerminalWorkReceiptLoad | null = null;
  try {
    await input.database.withExclusiveTransactionAsync(async (transaction) => {
      const transactionInput = { ...input, database: transaction };
      assertCurrent(input.isCurrent);
      const row = await loadExactReceiptRow(transactionInput);
      if (!row) {
        result = { receipt: null, bindingRequired: false };
        return;
      }
      const bindingInput: TerminalWorkReceiptBindingInput = {
        ...transactionInput,
        localId: row.local_id,
        workOrderId: row.work_order_id,
        correctionForOperationId: row.correction_for_operation_id,
        batchId: row.batch_id,
        schemaVersion: row.schema_version,
        createdAt: row.created_at,
      };
      if (!exactRow(row, bindingInput, wallNow)) {
        result = { receipt: null, bindingRequired: true };
        return;
      }
      const batch = await loadBatchScope(transaction, {
        batchId: bindingInput.batchId,
        ...(input.isCurrent ? { isCurrent: input.isCurrent } : {}),
      });
      if (!batch) throw new Error(READ_FAILED);
      assertBatchScope(batch, bindingInput);
      const projectionState = receiptProjectionState(batch);
      if (projectionState === 'PENDING' || projectionState === 'BLOCKED') {
        result = { receipt: null, bindingRequired: false };
        return;
      }
      if (projectionState !== 'TERMINAL') {
        throw new Error(READ_FAILED);
      }
      const operations = await loadJournalOperations(transaction, {
        batchId: bindingInput.batchId,
        ...(input.isCurrent ? { isCurrent: input.isCurrent } : {}),
      });
      assertJournalScope(batch, operations, bindingInput, false);
      await assertTerminalOperation(transaction, operations, bindingInput);
      assertCurrent(input.isCurrent);
      if (operations.some((operation) => !['APPLIED', 'CONFLICT', 'REJECTED', 'QUARANTINED'].includes(operation.status ?? ''))) {
        throw new Error(BINDING_INVALID);
      }
      // A valid sealed binding may finish with a conflict or rejection. Keep
      // the binding durable for recovery without publishing an applied receipt.
      result = {
        receipt: operations.every((operation) => operation.status === 'APPLIED') ? toReceipt(row) : null,
        bindingRequired: false,
      };
    });
    assertCurrent(input.isCurrent);
    if (!result) throw new Error(READ_FAILED);
    return result;
  } catch (error) {
    if (isKnownReceiptError(error)) throw error;
    throw new Error(READ_FAILED);
  }
}
