'use strict';

const {
  CLEANUP_COUNT_KEYS,
  GATE_DEFINITIONS,
  canonicalBytes,
  hasExactKeys,
  invariant,
  sha256,
} = require('../lib/staging-gate-contract.cjs');

function validateRelationships(gate, observations, context, readiness) {
  invariant(hasExactKeys(observations, context.definition.observations), `${gate} readback observation schema is invalid`);
  for (const [key, value] of Object.entries(observations)) {
    if (key.endsWith('SourceSha') || key === 'releaseSha') invariant(typeof value === 'string' && /^[0-9a-f]{40}$/.test(value), `${gate} ${key} is invalid`);
    else if (key === 'scannerImageDigest' || key === 'scannerDefinitionsDigest') invariant(typeof value === 'string' && /^sha256:[0-9a-f]{64}$/.test(value), `${gate} ${key} is invalid`);
    else if (key.endsWith('Sha256')) invariant(typeof value === 'string' && /^[0-9a-f]{64}$/.test(value), `${gate} ${key} is invalid`);
    else invariant(Number.isSafeInteger(value) && value >= 0, `${gate} ${key} is invalid`);
  }
  if (gate === 'backup-restore') invariant(observations.sourceInventorySha256 === observations.restoredInventorySha256 && observations.restoredFixtureCount > 0 && observations.residualFixtureCount === 0, 'backup/restore semantic readback failed');
  if (gate === 'failed-deploy') invariant(observations.baselineImageSetSha256 === observations.rollbackImageSetSha256 && observations.baselineImageSetSha256 !== observations.candidateImageSetSha256 && observations.baselineSourceSha === observations.rollbackSourceSha && observations.candidateSourceSha === context.args.sourceSha && observations.failedTransactionCount === 1, 'failed-deploy rollback readback failed');
  if (gate === 'forward-fix') invariant(observations.failedMigrationSha256 !== observations.repairMigrationSha256 && observations.schemaBeforeSha256 !== observations.schemaAfterFailureSha256 && observations.schemaAfterRepairSha256 !== observations.schemaAfterFailureSha256 && observations.failedMigrationCount === 1 && observations.pendingMigrationCount === 0, 'forward-fix readback failed');
  if (gate === 'redis-outage') invariant(observations.submittedCount > 0 && observations.terminalCount === observations.submittedCount && observations.uniqueTerminalCount === observations.submittedCount && ['waitingCount', 'activeCount', 'delayedCount', 'failedCount', 'lostCount', 'duplicateCount'].every((key) => observations[key] === 0), 'Redis outage readback failed');
  if (gate === 'provider-outage') {
    invariant(observations.mailIdentitySha256 === sha256(canonicalBytes(context.target.externalProviders.mail))
      && observations.aiIdentitySha256 === sha256(canonicalBytes(context.target.externalProviders.ai))
      && observations.storageIdentitySha256 === sha256(canonicalBytes(context.target.externalProviders.storage))
      && observations.scannerIdentitySha256 === sha256(canonicalBytes(context.target.externalProviders.scanner))
      && observations.mailRouteReadbackSha256 === observations.mailRestoredRouteReadbackSha256
      && observations.mailOutageCount > 0 && observations.mailOutageCount === observations.mailRecoveryCount
      && observations.aiOutageCount > 0 && observations.aiOutageCount === observations.aiRecoveryCount
      && observations.storageOutageCount > 0 && observations.storageOutageCount === observations.storageRecoveryCount
      && observations.scannerCleanCount > 0 && observations.scannerInfectedCount > 0 && observations.scannerFailedCount > 0
      && observations.scannerRagExcludedCount >= observations.scannerInfectedCount + observations.scannerFailedCount
      && observations.preexistingSignedUrlCount > 0 && observations.signedUrlExpiredCount === observations.preexistingSignedUrlCount
      && observations.signedUrlPostExpiryDeniedCount === observations.preexistingSignedUrlCount
      && ['mailResidualCount', 'aiResidualCount', 'storageResidualCount', 'scannerResidualCount', 'productionCredentialMatchCount'].every((key) => observations[key] === 0),
    'provider outage identity/recovery/cleanup readback failed');
    invariant(readiness.providerIdentity?.mailIdentity && readiness.providerIdentity?.aiProjectIdentitySha256,
      'provider outage preflight identity attestations are missing');
  }
  if (gate === 'secret-rotation') invariant(['preCurrentAcceptedCount', 'preReplacementRejectedCount', 'overlapCurrentAcceptedCount', 'overlapReplacementAcceptedCount', 'postCurrentRejectedCount', 'postReplacementAcceptedCount'].every((key) => observations[key] > 0) && observations.revokedFixtureResidualCount === 0, 'secret rotation readback failed');
  if (gate === 'sentry') invariant(observations.releaseSha === context.args.sourceSha && observations.sourceMapUploadSha256 === observations.sourceMapReadbackSha256 && observations.deliveredEventCount > 0 && observations.productionProjectMatchCount === 0, 'Sentry delivery/release readback failed');
  if (gate === 'cloudflare-waf') invariant(observations.baselineRulesetSha256 === observations.restoredRulesetSha256 && observations.baselineRulesetSha256 !== observations.mutatedRulesetSha256 && observations.productionRulesetBeforeSha256 === observations.productionRulesetAfterSha256 && observations.tunnelRouteSha256 === readiness.providerIdentity?.tunnelRouteSha256 && observations.challengeCount > 0 && observations.blockCount > 0 && observations.allowCount > 0 && observations.temporaryRuleCountAfter === 0, 'Cloudflare WAF/tunnel readback failed');
}

async function executeGate(plan, context, readiness, dependencies = {}) {
  invariant(plan && GATE_DEFINITIONS.some((definition) => definition.slug === plan.gate), 'semantic executor gate plan is invalid');
  invariant(readiness?.ready === true, `${plan.gate} semantic executor requires successful preflight`);
  const directRunner = dependencies.directGateRunner || require('./direct-gates.cjs').executeDirectGate;
  const result = await directRunner(plan, context, readiness, dependencies);
  invariant(result?.status === 'PASS', `${plan.gate} direct semantic operation did not PASS`);
  validateRelationships(plan.gate, result.observations, context, readiness);
  invariant(hasExactKeys(result.cleanup, CLEANUP_COUNT_KEYS)
    && CLEANUP_COUNT_KEYS.every((key) => result.cleanup[key] === 0), `${plan.gate} direct cleanup is not zero`);
  return {
    status: 'PASS',
    assertions: Object.fromEntries(context.definition.assertions.map((key) => [key, true])),
    observations: result.observations,
    cleanup: result.cleanup,
  };
}

module.exports = { executeGate, validateRelationships };
