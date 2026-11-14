import { SQLiteStorage } from 'expo-sqlite/kv-store';

// The workspace name is not a secret: remembering it only saves a technician from retyping it with gloves on.
// It lives in its own row of the preferences database and never holds credentials.
const LAST_WORKSPACE_KEY = 'last-workspace-v1';
const MAX_WORKSPACE_LENGTH = 255;

let storage: SQLiteStorage | null | undefined;
function open(): SQLiteStorage | null {
  if (storage === undefined) {
    try { storage = new SQLiteStorage('NerythPreferences'); } catch { storage = null; }
  }
  return storage;
}

export function readLastWorkspace(): string {
  try {
    const value = open()?.getItemSync(LAST_WORKSPACE_KEY);
    return typeof value === 'string' && value.length <= MAX_WORKSPACE_LENGTH && value.trim() === value ? value : '';
  } catch { return ''; }
}

export function rememberWorkspace(workspace: string): void {
  const value = workspace.trim();
  if (value.length < 2 || value.length > MAX_WORKSPACE_LENGTH) return;
  try { open()?.setItemSync(LAST_WORKSPACE_KEY, value); } catch { /* Remembering is a convenience; sign-in must never depend on it. */ }
}
