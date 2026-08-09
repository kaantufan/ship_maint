export function assertAliasCompanyBijection(accounts) {
  const companyByAlias = new Map();
  const aliasByCompany = new Map();
  for (const account of accounts) {
    const existingCompany = companyByAlias.get(account.tenantAlias);
    if (existingCompany !== undefined && existingCompany !== account.companyId) {
      throw new Error('tenantAlias must map to exactly one companyId');
    }
    const existingAlias = aliasByCompany.get(account.companyId);
    if (existingAlias !== undefined && existingAlias !== account.tenantAlias) {
      throw new Error('companyId must map to exactly one tenantAlias');
    }
    companyByAlias.set(account.tenantAlias, account.companyId);
    aliasByCompany.set(account.companyId, account.tenantAlias);
  }
}

export function assertGloballyUniqueExpectedEventIds(accounts) {
  const seen = new Set();
  for (const account of accounts) {
    for (const eventId of account.realtimeProbe.expectedEventIds) {
      if (seen.has(eventId)) throw new Error('expected realtime event IDs must be globally unique across every tenant and principal');
      seen.add(eventId);
    }
  }
}

export function requiredReconnectEventsPerAccount(distributed, poolSize, minimumReconnectAttempts) {
  if (!Number.isInteger(poolSize) || poolSize < 1) throw new Error('reconnect pool size must be positive');
  const scheduledAttempts = distributed ? 75000 : minimumReconnectAttempts;
  return Math.ceil(scheduledAttempts / poolSize);
}
