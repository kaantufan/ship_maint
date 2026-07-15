import { parseQuantityDecimalString, parseStockDecimalString, type DecimalString } from '../lib/decimalString';

export type InventoryCommandKind = 'adjustment' | 'facility-mapping';

type AdjustmentDraft =
    | { type: 'RESTOCK'; quantity: DecimalString; reason?: string; expectedVersion: number }
    | { type: 'REMOVE'; quantity: DecimalString; reason: string; expectedVersion: number }
    | { type: 'COUNT_CORRECTION'; newQuantity: DecimalString; reason: string; expectedVersion: number };

type FacilityMappingDraft = {
    facilityId: string;
    reason: string;
    expectedVersion: number;
};

export type InventoryCommandPayload = AdjustmentDraft | FacilityMappingDraft;

export interface RegisteredInventoryCommand {
    kind: InventoryCommandKind;
    itemId: string;
    fingerprint: string;
    idempotencyKey: string;
    payload: InventoryCommandPayload;
}

interface PersistedRegistry {
    version: 1;
    principal: string;
    commands: RegisteredInventoryCommand[];
}

export const INVENTORY_COMMAND_STORAGE_KEY = 'neryth.inventory-unresolved-commands';
const STORAGE_VERSION = 1;
const INT_MAX = 2_147_483_647;
const REASON_MAX = 1000;
const registry = new Map<string, RegisteredInventoryCommand>();
let hydratedPrincipal: string | null = null;

function scopeKey(kind: InventoryCommandKind, itemId: string): string {
    return `${kind}:${itemId}`;
}

function storageAvailable(): boolean {
    try {
        return typeof window !== 'undefined' && typeof window.sessionStorage !== 'undefined';
    } catch {
        return false;
    }
}

function hasOnlyKeys(value: Record<string, unknown>, allowed: string[]): boolean {
    const keys = Object.keys(value).sort();
    return keys.length === allowed.length && keys.every((key, index) => key === [...allowed].sort()[index]);
}

function isBoundedInteger(value: unknown, min: number): value is number {
    return typeof value === 'number'
        && Number.isSafeInteger(value)
        && value >= min
        && value <= INT_MAX;
}

function isCanonicalQuantity(value: unknown, allowZero = false): value is DecimalString {
    try {
        return (allowZero ? parseStockDecimalString(value) : parseQuantityDecimalString(value)) === value;
    } catch {
        return false;
    }
}

function isNonEmpty(value: unknown): value is string {
    return typeof value === 'string' && value.trim().length > 0;
}

function isBoundedReason(value: unknown): value is string {
    return isNonEmpty(value) && value.trim().length <= REASON_MAX;
}

function isAdjustmentPayload(payload: unknown): payload is AdjustmentDraft {
    if (!payload || typeof payload !== 'object') return false;
    const value = payload as Record<string, unknown>;
    if (!isBoundedInteger(value.expectedVersion, 0) || typeof value.type !== 'string') return false;
    if (value.type === 'RESTOCK') {
        const allowed = value.reason === undefined
            ? ['expectedVersion', 'quantity', 'type']
            : ['expectedVersion', 'quantity', 'reason', 'type'];
        return isCanonicalQuantity(value.quantity)
            && (value.reason === undefined
                || (typeof value.reason === 'string' && value.reason.trim().length <= REASON_MAX))
            && hasOnlyKeys(value, allowed);
    }
    if (value.type === 'REMOVE') {
        return isCanonicalQuantity(value.quantity)
            && isBoundedReason(value.reason)
            && hasOnlyKeys(value, ['expectedVersion', 'quantity', 'reason', 'type']);
    }
    if (value.type === 'COUNT_CORRECTION') {
        return isCanonicalQuantity(value.newQuantity, true)
            && isBoundedReason(value.reason)
            && hasOnlyKeys(value, ['expectedVersion', 'newQuantity', 'reason', 'type']);
    }
    return false;
}

function isMappingPayload(payload: unknown): payload is FacilityMappingDraft {
    if (!payload || typeof payload !== 'object') return false;
    const value = payload as Record<string, unknown>;
    return isNonEmpty(value.facilityId)
        && isBoundedReason(value.reason)
        && isBoundedInteger(value.expectedVersion, 0)
        && hasOnlyKeys(value, ['expectedVersion', 'facilityId', 'reason']);
}

function isCommand(value: unknown): value is RegisteredInventoryCommand {
    if (!value || typeof value !== 'object') return false;
    const command = value as Record<string, unknown>;
    if ((command.kind !== 'adjustment' && command.kind !== 'facility-mapping')
        || !isNonEmpty(command.itemId)
        || !isNonEmpty(command.fingerprint)
        || !isNonEmpty(command.idempotencyKey)
        || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(command.idempotencyKey)
        || !hasOnlyKeys(command, ['fingerprint', 'idempotencyKey', 'itemId', 'kind', 'payload'])) return false;
    try {
        const canonical = command.kind === 'adjustment'
            ? isAdjustmentPayload(command.payload)
                ? canonicalPayload('adjustment', command.payload)
                : null
            : isMappingPayload(command.payload)
                ? canonicalPayload('facility-mapping', command.payload)
                : null;
        if (!canonical) return false;
        return command.fingerprint === JSON.stringify(canonical)
            && JSON.stringify(command.payload) === JSON.stringify(canonical);
    } catch {
        return false;
    }
}

function canonicalPayload(
    kind: InventoryCommandKind,
    payload: InventoryCommandPayload,
): InventoryCommandPayload {
    if (kind === 'adjustment') {
        if (!isAdjustmentPayload(payload)) throw new Error('Invalid adjustment command payload');
        if (payload.type === 'COUNT_CORRECTION') {
            return {
                type: payload.type,
                newQuantity: payload.newQuantity,
                reason: payload.reason.trim(),
                expectedVersion: payload.expectedVersion,
            };
        }
        if (payload.type === 'REMOVE') {
            return {
                type: payload.type,
                quantity: payload.quantity,
                reason: payload.reason.trim(),
                expectedVersion: payload.expectedVersion,
            };
        }
        return {
            type: payload.type,
            quantity: payload.quantity,
            ...(payload.reason === undefined ? {} : { reason: payload.reason.trim() }),
            expectedVersion: payload.expectedVersion,
        };
    }
    if (!isMappingPayload(payload)) throw new Error('Invalid facility-mapping command payload');
    return {
        facilityId: payload.facilityId,
        reason: payload.reason.trim(),
        expectedVersion: payload.expectedVersion,
    };
}

function discardPersisted(): void {
    if (storageAvailable()) {
        try { sessionStorage.removeItem(INVENTORY_COMMAND_STORAGE_KEY); } catch { /* unavailable */ }
    }
    registry.clear();
    hydratedPrincipal = null;
}

function hydrate(principal: string): void {
    if (hydratedPrincipal === principal) return;
    registry.clear();
    hydratedPrincipal = principal;
    if (!storageAvailable()) return;

    let raw: string | null = null;
    try { raw = sessionStorage.getItem(INVENTORY_COMMAND_STORAGE_KEY); } catch { return; }
    if (!raw) return;
    try {
        const parsed = JSON.parse(raw) as Partial<PersistedRegistry>;
        if (parsed.version !== STORAGE_VERSION
            || parsed.principal !== principal
            || !Array.isArray(parsed.commands)
            || !hasOnlyKeys(parsed as Record<string, unknown>, ['commands', 'principal', 'version'])
            || !parsed.commands.every(isCommand)
            || new Set(parsed.commands.map((command) => scopeKey(command.kind, command.itemId))).size !== parsed.commands.length) {
            discardPersisted();
            hydratedPrincipal = principal;
            return;
        }
        for (const command of parsed.commands) {
            registry.set(scopeKey(command.kind, command.itemId), command);
        }
    } catch {
        discardPersisted();
        hydratedPrincipal = principal;
    }
}

function persist(principal: string): void {
    if (!storageAvailable()) return;
    const envelope: PersistedRegistry = {
        version: STORAGE_VERSION,
        principal,
        commands: Array.from(registry.values()),
    };
    try {
        if (envelope.commands.length === 0) sessionStorage.removeItem(INVENTORY_COMMAND_STORAGE_KEY);
        else sessionStorage.setItem(INVENTORY_COMMAND_STORAGE_KEY, JSON.stringify(envelope));
    } catch { /* unavailable */ }
}

export function getInventoryCommand(
    principal: string,
    kind: InventoryCommandKind,
    itemId: string,
    payload: InventoryCommandPayload,
): RegisteredInventoryCommand {
    hydrate(principal);
    const key = scopeKey(kind, itemId);
    const canonical = canonicalPayload(kind, payload);
    const fingerprint = JSON.stringify(canonical);
    const existing = registry.get(key);
    if (existing?.fingerprint === fingerprint) return existing;

    const next: RegisteredInventoryCommand = {
        kind,
        itemId,
        fingerprint,
        idempotencyKey: crypto.randomUUID(),
        payload: canonical,
    };
    registry.set(key, next);
    persist(principal);
    return next;
}

export function getUnresolvedInventoryCommands(principal: string): RegisteredInventoryCommand[] {
    hydrate(principal);
    return Array.from(registry.values()).sort((left, right) => (
        scopeKey(left.kind, left.itemId).localeCompare(scopeKey(right.kind, right.itemId))
    ));
}

export function findInventoryCommand(
    principal: string,
    kind: InventoryCommandKind,
    itemId: string,
): RegisteredInventoryCommand | null {
    hydrate(principal);
    return registry.get(scopeKey(kind, itemId)) ?? null;
}

export function clearInventoryCommand(principal: string, kind: InventoryCommandKind, itemId: string): void {
    hydrate(principal);
    registry.delete(scopeKey(kind, itemId));
    persist(principal);
}

export function clearInventoryCommandRegistry(): void {
    discardPersisted();
}
