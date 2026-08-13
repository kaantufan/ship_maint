import type { SecureSecretStore } from '@/security/secureStore';

const INSTALLATION_ID_KEY = 'neryth.installation-id.v1';
const ACTIVE_VAULT_SLOT_KEY = 'neryth.active-vault-slot.v1';
export const ACTIVE_REFRESH_TOKEN_KEY = 'neryth.refresh-token.active.v1';

export type ActiveVaultSlot = { version: 1; slot: string | null; slots: readonly string[] };

const OPAQUE_SLOT_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function activateVaultSlot(locator: ActiveVaultSlot, slot: string): ActiveVaultSlot {
  if (!OPAQUE_SLOT_PATTERN.test(slot)) throw new Error('ACTIVE_VAULT_SLOT_INVALID');
  const slots = [slot, ...locator.slots.filter((candidate) => candidate !== slot)];
  if (slots.length > 16) throw new Error('ACTIVE_VAULT_SLOT_LIMIT_EXCEEDED');
  return { version: 1, slot, slots };
}

export function deactivateVaultSlot(locator: ActiveVaultSlot): ActiveVaultSlot {
  const slots = [...locator.slots];
  if (slots.length > 16 || slots.some((slot) => !OPAQUE_SLOT_PATTERN.test(slot))
    || new Set(slots).size !== slots.length) throw new Error('ACTIVE_VAULT_SLOT_INVALID');
  return { version: 1, slot: null, slots };
}

export async function loadActiveVaultSlot(secrets: SecureSecretStore): Promise<ActiveVaultSlot | null> {
  const encoded = await secrets.get(ACTIVE_VAULT_SLOT_KEY, 'PROVISIONING_MARKER');
  if (!encoded) return null;
  try {
    const parsed = JSON.parse(encoded) as Record<string, unknown>;
    if (parsed.version !== 1 || (parsed.slot !== null && typeof parsed.slot !== 'string')
      || (typeof parsed.slot === 'string' && !OPAQUE_SLOT_PATTERN.test(parsed.slot))
      || Object.keys(parsed).some((key) => key !== 'version' && key !== 'slot' && key !== 'slots')) {
      throw new Error('invalid');
    }
    const slots = parsed.slots === undefined && typeof parsed.slot === 'string' ? [parsed.slot] : parsed.slots ?? [];
    if (!Array.isArray(slots) || slots.length > 16
      || slots.some((slot) => typeof slot !== 'string' || !OPAQUE_SLOT_PATTERN.test(slot))
      || new Set(slots).size !== slots.length
      || (typeof parsed.slot === 'string' && !slots.includes(parsed.slot))) {
      throw new Error('invalid');
    }
    return typeof parsed.slot === 'string'
      ? activateVaultSlot({ version: 1, slot: parsed.slot, slots }, parsed.slot)
      : deactivateVaultSlot({ version: 1, slot: null, slots });
  } catch {
    throw new Error('ACTIVE_VAULT_SLOT_INVALID');
  }
}

export async function persistActiveVaultSlot(
  secrets: SecureSecretStore,
  locator: ActiveVaultSlot,
): Promise<void> {
  const normalized = locator.slot === null ? deactivateVaultSlot(locator) : activateVaultSlot(locator, locator.slot);
  await secrets.set(ACTIVE_VAULT_SLOT_KEY, JSON.stringify(normalized), 'PROVISIONING_MARKER');
}

export async function clearActiveVaultSlot(secrets: SecureSecretStore): Promise<void> {
  await secrets.remove(ACTIVE_VAULT_SLOT_KEY);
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
