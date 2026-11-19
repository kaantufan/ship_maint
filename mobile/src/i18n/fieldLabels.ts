const SECTOR_KEYS = {
  DEFAULT: 'field.sectors.DEFAULT',
  MARITIME: 'field.sectors.MARITIME',
  AVIATION: 'field.sectors.AVIATION',
  MANUFACTURING: 'field.sectors.MANUFACTURING',
  FACILITY_MANAGEMENT: 'field.sectors.FACILITY_MANAGEMENT',
  TRANSPORTATION: 'field.sectors.TRANSPORTATION',
  ENERGY: 'field.sectors.ENERGY',
  TELECOMMUNICATIONS: 'field.sectors.TELECOMMUNICATIONS',
  AGRICULTURE: 'field.sectors.AGRICULTURE',
  CONSTRUCTION: 'field.sectors.CONSTRUCTION',
  WATER_WASTEWATER: 'field.sectors.WATER_WASTEWATER',
} as const;

const WORK_STATUS_KEYS = {
  DRAFT: 'field.status.DRAFT',
  OPEN: 'field.status.OPEN',
  IN_PROGRESS: 'field.status.IN_PROGRESS',
  ON_HOLD: 'field.status.ON_HOLD',
  COMPLETED: 'field.status.COMPLETED',
  CANCELLED: 'field.status.CANCELLED',
} as const;

const CRITICALITY_KEYS = {
  LOW: 'field.priority.LOW',
  MEDIUM: 'field.priority.MEDIUM',
  HIGH: 'field.priority.HIGH',
  CRITICAL: 'field.priority.CRITICAL',
} as const;

const SYNC_STATE_KEYS = {
  RETRYABLE: 'field.syncState.RETRYABLE',
  CONFLICT: 'field.syncState.CONFLICT',
  REJECTED: 'field.syncState.REJECTED',
  QUARANTINED: 'field.syncState.QUARANTINED',
} as const;

const RECOVERY_ACTION_KEYS = {
  RETRY: 'field.inbox.recoveryActions.RETRY',
  DEFER: 'field.inbox.recoveryActions.DEFER',
  CORRECT: 'field.inbox.recoveryActions.CORRECT',
  OMIT: 'field.inbox.recoveryActions.OMIT',
} as const;

type ValueOf<T> = T[keyof T];

export function sectorTranslationKey(value: unknown): ValueOf<typeof SECTOR_KEYS> | 'field.sectors.unknown' {
  if (typeof value !== 'string') return 'field.sectors.unknown';
  return SECTOR_KEYS[value as keyof typeof SECTOR_KEYS] ?? 'field.sectors.unknown';
}

export function workStatusTranslationKey(value: unknown): ValueOf<typeof WORK_STATUS_KEYS> | 'field.status.unknown' {
  if (typeof value !== 'string') return 'field.status.unknown';
  return WORK_STATUS_KEYS[value as keyof typeof WORK_STATUS_KEYS] ?? 'field.status.unknown';
}

export function criticalityTranslationKey(value: unknown): ValueOf<typeof CRITICALITY_KEYS> | 'field.criticality.unknown' {
  if (typeof value !== 'string') return 'field.criticality.unknown';
  return CRITICALITY_KEYS[value as keyof typeof CRITICALITY_KEYS] ?? 'field.criticality.unknown';
}

export function syncStateTranslationKey(value: unknown): ValueOf<typeof SYNC_STATE_KEYS> | 'field.syncState.unknown' {
  if (typeof value !== 'string') return 'field.syncState.unknown';
  return SYNC_STATE_KEYS[value as keyof typeof SYNC_STATE_KEYS] ?? 'field.syncState.unknown';
}

export function recoveryActionTranslationKey(value: unknown): ValueOf<typeof RECOVERY_ACTION_KEYS> | null {
  if (typeof value !== 'string') return null;
  return RECOVERY_ACTION_KEYS[value as keyof typeof RECOVERY_ACTION_KEYS] ?? null;
}

type Tone = 'neutral' | 'active' | 'warning' | 'critical' | 'success';

// Chip tone per work state and priority, so lists read at a glance instead of showing every chip in grey.
export function workStatusTone(value: unknown): Tone {
  return value === 'COMPLETED' ? 'success' : value === 'IN_PROGRESS' ? 'active' : value === 'ON_HOLD' ? 'warning' : 'neutral';
}

export function priorityTone(value: unknown): Tone {
  return value === 'CRITICAL' ? 'critical' : value === 'HIGH' ? 'warning' : 'neutral';
}
