type InventoryCommandKind = 'adjustment' | 'facility-mapping';

interface RegisteredCommand {
    fingerprint: string;
    idempotencyKey: string;
}

const registry = new Map<string, RegisteredCommand>();

function scopeKey(principal: string, kind: InventoryCommandKind, itemId: string): string {
    return `${principal}:${kind}:${itemId}`;
}

export function getInventoryCommandKey(
    principal: string,
    kind: InventoryCommandKind,
    itemId: string,
    fingerprint: string,
): string {
    const key = scopeKey(principal, kind, itemId);
    const existing = registry.get(key);
    if (existing?.fingerprint === fingerprint) return existing.idempotencyKey;

    const next = { fingerprint, idempotencyKey: crypto.randomUUID() };
    registry.set(key, next);
    return next.idempotencyKey;
}

export function clearInventoryCommand(
    principal: string,
    kind: InventoryCommandKind,
    itemId: string,
): void {
    registry.delete(scopeKey(principal, kind, itemId));
}

export function clearInventoryCommandRegistry(): void {
    registry.clear();
}
