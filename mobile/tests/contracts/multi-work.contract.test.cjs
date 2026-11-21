const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const mobileRoot = path.resolve(__dirname, '../..');
const read = (relativePath) => fs.readFileSync(path.join(mobileRoot, relativePath), 'utf8');

test('multi-work execution authority is explicit and never falls back to the first projection', () => {
  const runtime = read('src/runtime/composition.ts');
  const production = read('src/components/ProductionMyWork.tsx');
  const list = read('src/components/AssignedWorkList.tsx');
  assert.doesNotMatch(runtime, /\bwork\s*\[\s*0\s*\]/);
  assert.match(runtime, /workItems: readonly CachedAssignedWork\[\]/);
  assert.match(runtime, /selectedWorkLocalId: string \| null/);
  assert.match(runtime, /selectWork\(localId: string\): Promise<void>/);
  assert.match(production, /snapshot\.workItems\.find/);
  assert.match(production, /runtime\.selectWork\(localId\)/);
  assert.match(list, /workItems\.map/);
  assert.match(list, /minimumTouchTarget/);
  assert.match(list, /maxFontSizeMultiplier/);
  assert.match(list, /writingDirection: 'auto'/);
});

test('work, draft and submission storage is authorization-version scoped and monotonic', () => {
  const migrations = read('src/db/migrations.ts');
  const repository = read('src/features/work-execution/repository.ts');
  const coordinator = read('src/features/work-execution/coordinator.ts');
  assert.match(migrations, /id: 10[\s\S]*PRIMARY KEY \(company_id, principal_id, authz_version, facility_id, local_id\)/);
  assert.match(migrations, /AUTHORIZATION_MIGRATION_REQUIRED/);
  assert.match(migrations, /work_item_monotonic_authority_guard/);
  assert.match(repository, /ON CONFLICT\(company_id,principal_id,authz_version,facility_id,local_id\)/);
  assert.match(coordinator, /work_submission_stage\(company_id,principal_id,authz_version,facility_id,local_id/);
});

test('queue and correction ownership are runtime-single-flight and durable source-transition CAS bound', () => {
  const runtime = read('src/runtime/composition.ts');
  const repository = read('src/features/work-execution/repository.ts');
  const coordinator = read('src/features/work-execution/coordinator.ts');
  assert.match(runtime, /workQueueFlights = new Map<string/);
  assert.match(runtime, /sameWorkDraftRevision\(this\.snapshot\.draft, draft\)/);
  assert.match(runtime, /restoreWorkDraft\([\s\S]*sameWorkDraftRevision\(durable, draft\)/);
  assert.match(runtime, /active\.sourceRevision === sourceRevision[\s\S]*active\.flight/);
  assert.match(runtime, /workCorrectionFlights = new Map<string, Promise<WorkExecutionDraft>>/);
  assert.match(runtime, /prepareSyncCorrection\([\s\S]*prepareConflictCorrectionDraft/);
  assert.match(runtime, /prepareSyncCorrection\([\s\S]*this\.workCorrectionFlights\.set/);
  assert.match(repository, /const transitionAllowed = draft\.status === 'LOCAL_DRAFT'[\s\S]*?: draft\.status === 'PENDING_EVIDENCE'\s*\?\s*expected\.syncState === 'LOCAL_DRAFT'[\s\S]*?: draft\.status === 'QUARANTINED'\s*&&\s*expected\.syncState === 'PENDING_EVIDENCE';/);
  assert.match(repository, /sync_state=\? AND base_version=\? AND updated_at=\?/);
  assert.match(coordinator, /persistWorkDraft\(transaction, queued, undefined,[\s\S]*syncState: 'LOCAL_DRAFT'/);
  assert.match(coordinator, /prepareConflictCorrectionDraft[\s\S]*syncState: terminalState/);
  const correctionPreparation = coordinator.slice(coordinator.indexOf('export async function prepareConflictCorrectionDraft'));
  assert.doesNotMatch(correctionPreparation, /queueWorkDraftOffline\(/);
});

test('sync recovery commands and receipts are durable, scope-partitioned and runtime-owned', () => {
  const migrations = read('src/db/migrations.ts');
  const journal = read('src/sync/recoveryJournal.ts');
  const runtime = read('src/runtime/composition.ts');
  const actions = read('src/components/RecoveryActionButtons.tsx');
  const more = read('src/components/MorePanel.tsx');
  const center = read('src/components/SyncCenter.tsx');
  const queries = read('src/field/queries.ts');
  assert.match(migrations, /id: 13[\s\S]*CREATE TABLE sync_recovery_intent/);
  assert.match(migrations, /CREATE TABLE sync_recovery_receipt/);
  assert.match(migrations, /sync_recovery_intent_active_scope_idx[\s\S]*WHERE state='PENDING'/);
  assert.match(migrations, /sync_recovery_receipt_immutable_update_guard/);
  assert.match(journal, /executeDurableSyncRecovery[\s\S]*acquireSyncRecoveryIntent[\s\S]*dispatch\(intent\.command\)[\s\S]*completeSyncRecoveryIntent/);
  assert.match(runtime, /syncRecoveryFlights = new Map<string/);
  assert.match(runtime, /recoverSyncAttention\([\s\S]*executeDurableSyncRecovery/);
  assert.match(runtime, /\.\.\.this\.syncRecoveryFlights\.values\(\)/);
  assert.doesNotMatch(actions, /RECOVERY_IDENTITIES|randomUUID|idempotencyKey|deferUntil/);
  assert.match(actions, /runtime\.recoverSyncAttention\(item, action\)/);
  assert.doesNotMatch(more, /setRecoveredReceipts|operationId === receipt\.operationId/);
  assert.match(more, /useSyncRecoveryReceipts/);
  assert.match(center, /key=\{record\.receiptHash\}/);
  assert.match(queries, /'mobile-field', 'inbox'[\s\S]{0,200}scope\.deviceId/);
  assert.match(queries, /sync-recovery-receipts[\s\S]*scope\.deviceId/);
});

test('all durable drafts progress independently while only the selected draft is published', () => {
  const runtime = read('src/runtime/composition.ts');
  const queueStart = runtime.indexOf('queueWork(draft: WorkExecutionDraft)');
  const queueEnd = runtime.indexOf('private stopSyncProgress()', queueStart);
  const queueLifecycle = runtime.slice(queueStart, queueEnd);
  // Keep this declaration lookup tolerant of lifecycle parameters (including
  // nested function types such as `() => boolean`) while still anchoring the
  // slice to the actual private method, not a call site or comment.
  const resumeDeclaration = runtime.match(
    /private\s+async\s+resumePendingEvidence\s*\([^{}]*\)\s*:\s*Promise<void>\s*\{/,
  );
  const resumeStart = resumeDeclaration?.index ?? -1;
  const resumeEnd = runtime.indexOf('private async resumePendingEvidenceDraft', resumeStart);
  const resumeLifecycle = runtime.slice(resumeStart, resumeEnd);
  const resumeOutcomeStart = runtime.indexOf('private async resumePendingEvidenceWithOutcome');
  const resumeOutcomeEnd = runtime.indexOf('private async resumePendingEvidenceDraft', resumeOutcomeStart);
  const resumeOutcomeLifecycle = runtime.slice(resumeOutcomeStart, resumeOutcomeEnd);
  const trackingStart = runtime.indexOf('private trackVaultOperation<T>');
  const trackingEnd = runtime.indexOf('private trackCredentialPublication<T>', trackingStart);
  const trackingLifecycle = runtime.slice(trackingStart, trackingEnd);

  assert.ok(queueStart >= 0 && queueEnd > queueStart);
  assert.ok(resumeStart >= 0 && resumeEnd > resumeStart);
  assert.ok(resumeOutcomeStart >= 0 && resumeOutcomeEnd > resumeOutcomeStart);
  assert.ok(trackingStart >= 0 && trackingEnd > trackingStart);
  assert.match(queueLifecycle, /void this\.trackVaultOperation\(\(\) => this\.resumePendingEvidence\(\)\)\.catch\(\(error\) => \{/);
  assert.match(queueLifecycle, /if \(this\.isSelectedWorkScopeCurrent\(draft\)\) this\.publish\(\{ errorCode: errorCode\(error\) \}\)/);
  assert.match(resumeLifecycle, /const drafts = await loadDurableWorkDrafts\(/);
  assert.match(resumeLifecycle, /const isCurrent = \(\) => this\.isRuntimeGenerationCurrent\(generation, vault, session\)/);
  assert.match(resumeLifecycle, /&& this\.foreground/);
  assert.match(resumeLifecycle, /&& this\.startupLifecycleGeneration === lifecycleGeneration/);
  assert.match(resumeLifecycle, /if \(!isCurrent\(\)\) return/);
  assert.match(resumeLifecycle, /\.filter\(\(draft\) => draft\.status === 'PENDING_EVIDENCE' && workDraftEvidenceItems\(draft\)\.length > 0\)/);
  assert.match(resumeOutcomeLifecycle, /:\s*Promise<PendingEvidenceRecoveryOutcome>\s*\{/);
  assert.match(resumeOutcomeLifecycle, /const isCurrent = \(\) => this\.isRuntimeGenerationCurrent\(generation, vault, session\)/);
  assert.match(resumeOutcomeLifecycle, /&& this\.foreground/);
  assert.match(resumeOutcomeLifecycle, /&& this\.startupLifecycleGeneration === lifecycleGeneration/);
  assert.match(resumeOutcomeLifecycle, /if \(!isCurrent\(\)\) return Object\.freeze\(\{ status: 'STALE' as const \}\)/);
  assert.match(resumeOutcomeLifecycle, /return await this\.resumePendingEvidenceDraft\(draft, isCurrent, options\)/);
  assert.match(resumeOutcomeLifecycle, /await this\.quarantineFailedEvidenceDraft\(draft, error, options\)/);
  assert.match(resumeOutcomeLifecycle, /if \(quarantined\.status === 'BLOCKED'\) return 'BLOCKED' as const/);
  assert.match(resumeOutcomeLifecycle, /if \(outcomes\.includes\('BLOCKED'\)\) return Object\.freeze\(\{ status: 'BLOCKED' as const \}\)/);
  assert.match(trackingLifecycle, /flight = Promise\.resolve\(\)\.then\(operation\)\.finally\(\(\) => \{/);
  assert.match(trackingLifecycle, /this\.vaultOperationFlights\.add\(flight\)/);
  assert.match(trackingLifecycle, /this\.vaultOperationFlights\.delete\(flight\)/);
  assert.match(runtime, /receiptFlights = new Map<string, AuthoritativeSinkFlight>/);
  assert.match(runtime, /authoritativeSinkFlightOwnerEquals\(existing, flightOwner\)/);
  assert.match(runtime, /await Promise\.allSettled\(\[settledFlight\]\)/);
  assert.match(runtime, /const replacement = this\.receiptFlights\.get\(key\)/);
  assert.match(runtime, /const latest = await restoreWorkDraft\([\s\S]*?currentDraft\.companyId/);
  assert.match(runtime, /this\.receiptFlights\.set\(key, Object\.freeze\(\{ \.\.\.flightOwner, flight \}\)\)/);
  assert.match(runtime, /if \(this\.receiptFlights\.get\(key\)\?\.flight === flight\) this\.receiptFlights\.delete\(key\)/);
  assert.match(runtime, /isSelectedWorkScopeCurrent/);
  assert.match(runtime, /if \(this\.isSelectedWorkScopeCurrent\(draft\)\) this\.publish/);
});

test('runner identity contains company, principal, authorization, facility and local work ID', () => {
  const runner = read('src/components/WorkExecutionRunner.tsx');
  assert.match(runner, /work\.companyId.*work\.principalId.*work\.authzVersion.*work\.facilityId.*work\.localId/);
  assert.match(runner, /<WorkExecutionRunnerSession key=\{executionKey\}/);
});
