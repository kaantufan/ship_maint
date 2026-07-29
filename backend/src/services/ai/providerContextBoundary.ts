/**
 * Opaque in-process provenance for RAG context assembled with the active
 * provider data-boundary policy. A plain object or serialized payload cannot
 * forge membership in this set.
 */
const providerPreparedContexts = new WeakSet<object>();

export function markProviderContextPrepared<T extends object>(context: T): T {
    providerPreparedContexts.add(context);
    return context;
}

export function isProviderContextPrepared(context: object): boolean {
    return providerPreparedContexts.has(context);
}
