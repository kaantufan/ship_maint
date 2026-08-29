import type { SecureSecretStore } from '@/security/secureStore';

const INSTALLATION_ID_KEY = 'neryth.installation-id.v1';
const ACTIVE_VAULT_SLOT_KEY = 'neryth.active-vault-slot.v1';
export const ACTIVE_REFRESH_TOKEN_KEY = 'neryth.refresh-token.active.v1';

export type OfflineDenyReason =
  | 'EXPLICIT_AUTH_REJECTION'
  | 'TERMINAL_REFRESH'
  | 'AUTHORITY_PERSISTENCE_FAILED'
  | 'IDENTITY_TRANSITION'
  | 'ACCOUNT_RESTRICTED'
  | 'PRIVACY_ONLY';

export type OfflineDenyMarker = {
  version: 1;
  reason: OfflineDenyReason;
  nonce: string;
};

export type ActiveVaultSlot = {
  version: 2;
  slot: string | null;
  slots: readonly string[];
  offlineDeny: OfflineDenyMarker | null;
};

type LegacyActiveVaultSlot = { version: 1; slot: string | null; slots?: readonly string[] };
type ActiveVaultSlotInput = ActiveVaultSlot | LegacyActiveVaultSlot;

const OPAQUE_SLOT_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MARKER_NONCE_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const OFFLINE_DENY_REASONS = new Set<OfflineDenyReason>([
  'EXPLICIT_AUTH_REJECTION',
  'TERMINAL_REFRESH',
  'AUTHORITY_PERSISTENCE_FAILED',
  'IDENTITY_TRANSITION',
  'ACCOUNT_RESTRICTED',
  'PRIVACY_ONLY',
]);

function normalizeSlots(slot: string | null, slots: readonly string[]): readonly string[] {
  if (slots.length > 16 || slots.some((candidate) => !OPAQUE_SLOT_PATTERN.test(candidate))
    || new Set(slots).size !== slots.length || (slot !== null && !slots.includes(slot))) {
    throw new Error('ACTIVE_VAULT_SLOT_INVALID');
  }
  return slot === null ? [...slots] : [slot, ...slots.filter((candidate) => candidate !== slot)];
}

function normalizeMarker(value: unknown): OfflineDenyMarker | null {
  if (value === null) return null;
  if (!value || typeof value !== 'object') throw new Error('ACTIVE_VAULT_SLOT_INVALID');
  const marker = value as Record<string, unknown>;
  if (marker.version !== 1 || typeof marker.reason !== 'string'
    || !OFFLINE_DENY_REASONS.has(marker.reason as OfflineDenyReason)
    || typeof marker.nonce !== 'string' || !MARKER_NONCE_PATTERN.test(marker.nonce)
    || Object.keys(marker).some((key) => key !== 'version' && key !== 'reason' && key !== 'nonce')) {
    throw new Error('ACTIVE_VAULT_SLOT_INVALID');
  }
  return { version: 1, reason: marker.reason as OfflineDenyReason, nonce: marker.nonce };
}

function normalizeLocator(locator: ActiveVaultSlotInput): ActiveVaultSlot {
  const slots = locator.slots ?? (locator.slot === null ? [] : [locator.slot]);
  if (locator.slot !== null && !OPAQUE_SLOT_PATTERN.test(locator.slot)) {
    throw new Error('ACTIVE_VAULT_SLOT_INVALID');
  }
  return {
    version: 2,
    slot: locator.slot,
    slots: normalizeSlots(locator.slot, slots),
    offlineDeny: locator.version === 2 ? normalizeMarker(locator.offlineDeny) : null,
  };
}

async function persistAndConfirm(
  secrets: SecureSecretStore,
  locator: ActiveVaultSlot,
): Promise<void> {
  const encoded = JSON.stringify(locator);
  await secrets.set(ACTIVE_VAULT_SLOT_KEY, encoded, 'PROVISIONING_MARKER');
  const confirmed = await secrets.get(ACTIVE_VAULT_SLOT_KEY, 'PROVISIONING_MARKER');
  if (confirmed !== encoded) throw new Error('ACTIVE_VAULT_SLOT_COMMIT_FAILED');
}

export function activateVaultSlot(locator: ActiveVaultSlotInput, slot: string): ActiveVaultSlot {
  if (!OPAQUE_SLOT_PATTERN.test(slot)) throw new Error('ACTIVE_VAULT_SLOT_INVALID');
  const normalized = normalizeLocator(locator);
  const slots = [slot, ...normalized.slots.filter((candidate) => candidate !== slot)];
  if (slots.length > 16) throw new Error('ACTIVE_VAULT_SLOT_LIMIT_EXCEEDED');
  return { ...normalized, slot, slots };
}

/** Adds an opaque slot to the directory without changing the active slot. */
export function reserveVaultSlot(locator: ActiveVaultSlotInput, slot: string): ActiveVaultSlot {
  if (!OPAQUE_SLOT_PATTERN.test(slot)) throw new Error('ACTIVE_VAULT_SLOT_INVALID');
  const normalized = normalizeLocator(locator);
  if (normalized.slots.includes(slot)) return { ...normalized, slots: [...normalized.slots] };
  if (normalized.slots.length >= 16) throw new Error('ACTIVE_VAULT_SLOT_LIMIT_EXCEEDED');
  return { ...normalized, slots: [...normalized.slots, slot] };
}

export function deactivateVaultSlot(locator: ActiveVaultSlotInput): ActiveVaultSlot {
  const normalized = normalizeLocator(locator);
  return { ...normalized, slot: null };
}

export async function loadActiveVaultSlot(secrets: SecureSecretStore): Promise<ActiveVaultSlot | null> {
  const encoded = await secrets.get(ACTIVE_VAULT_SLOT_KEY, 'PROVISIONING_MARKER');
  if (!encoded) return null;
  try {
    const parsed = JSON.parse(encoded) as Record<string, unknown>;
    if ((parsed.version !== 1 && parsed.version !== 2) || (parsed.slot !== null && typeof parsed.slot !== 'string')
      || (typeof parsed.slot === 'string' && !OPAQUE_SLOT_PATTERN.test(parsed.slot))
      || Object.keys(parsed).some((key) => key !== 'version' && key !== 'slot' && key !== 'slots' && key !== 'offlineDeny')
      || (parsed.version === 1 && parsed.offlineDeny !== undefined)
      || (parsed.version === 2 && parsed.offlineDeny === undefined)) {
      throw new Error('invalid');
    }
    const slots = parsed.slots === undefined && typeof parsed.slot === 'string' ? [parsed.slot] : parsed.slots ?? [];
    if (!Array.isArray(slots) || slots.length > 16
      || slots.some((slot) => typeof slot !== 'string' || !OPAQUE_SLOT_PATTERN.test(slot))
      || new Set(slots).size !== slots.length
      || (typeof parsed.slot === 'string' && !slots.includes(parsed.slot))) {
      throw new Error('invalid');
    }
    const normalized = normalizeLocator(parsed.version === 1
      ? { version: 1, slot: parsed.slot as string | null, slots: slots as string[] }
      : {
        version: 2,
        slot: parsed.slot as string | null,
        slots: slots as string[],
        offlineDeny: normalizeMarker(parsed.offlineDeny),
      });
    if (parsed.version === 1) await persistAndConfirm(secrets, normalized);
    return normalized;
  } catch {
    throw new Error('ACTIVE_VAULT_SLOT_INVALID');
  }
}

export async function persistActiveVaultSlot(
  secrets: SecureSecretStore,
  locator: ActiveVaultSlotInput,
): Promise<void> {
  const normalized = locator.slot === null ? deactivateVaultSlot(locator) : activateVaultSlot(locator, locator.slot);
  await persistAndConfirm(secrets, normalized);
}

export async function denyOfflineVaultAccess(
  secrets: SecureSecretStore,
  locator: ActiveVaultSlot | null,
  reason: OfflineDenyReason,
  nonce: string,
): Promise<ActiveVaultSlot> {
  if (!OFFLINE_DENY_REASONS.has(reason) || !MARKER_NONCE_PATTERN.test(nonce)) {
    throw new Error('OFFLINE_DENY_MARKER_INVALID');
  }
  const normalized = deactivateVaultSlot(locator ?? {
    version: 2, slot: null, slots: [], offlineDeny: null,
  });
  const denied: ActiveVaultSlot = {
    ...normalized,
    offlineDeny: { version: 1, reason, nonce },
  };
  await persistAndConfirm(secrets, denied);
  return denied;
}

export async function clearOfflineDenyAndActivateVaultSlot(
  secrets: SecureSecretStore,
  locator: ActiveVaultSlot,
  slot: string,
): Promise<ActiveVaultSlot> {
  const activated = activateVaultSlot(locator, slot);
  const cleared: ActiveVaultSlot = { ...activated, offlineDeny: null };
  await persistAndConfirm(secrets, cleared);
  return cleared;
}

export async function clearActiveVaultSlot(secrets: SecureSecretStore): Promise<void> {
  await secrets.remove(ACTIVE_VAULT_SLOT_KEY);
}

export async function removeActiveRefreshTokenAndConfirm(secrets: SecureSecretStore): Promise<void> {
  await secrets.remove(ACTIVE_REFRESH_TOKEN_KEY);
  if (await secrets.get(ACTIVE_REFRESH_TOKEN_KEY, 'REFRESH_TOKEN') !== null) {
    throw new Error('ACTIVE_REFRESH_TOKEN_REMOVE_FAILED');
  }
}

export async function loadOrCreateInstallationId(
  secrets: SecureSecretStore,
  randomId: () => string,
): Promise<string> {
  const existing = await secrets.get(INSTALLATION_ID_KEY, 'PROVISIONING_MARKER');
  if (existing !== null) {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(existing)) {
      throw new Error('INSTALLATION_ID_INVALID');
    }
    return existing;
  }
  const created = randomId();
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(created)) {
    throw new Error('INSTALLATION_ID_INVALID');
  }
  await secrets.set(INSTALLATION_ID_KEY, created, 'PROVISIONING_MARKER');
  const confirmed = await secrets.get(INSTALLATION_ID_KEY, 'PROVISIONING_MARKER');
  if (confirmed !== created) throw new Error('INSTALLATION_ID_COMMIT_FAILED');
  return created;
}
