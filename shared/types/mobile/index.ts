import { z } from 'zod';

export * from './signing.js';

export const MOBILE_CURRENT_PROTOCOL_VERSION = 2;
export const MOBILE_MINIMUM_PROTOCOL_VERSION = 1;
export const MOBILE_CURRENT_CONTRACT_VERSION = 2;
export const MOBILE_MINIMUM_CONTRACT_VERSION = 1;
export const MOBILE_SCHEMA_VERSION = 1;
export const MOBILE_MAX_BATCH_OPERATIONS = 50;
export const MOBILE_MAX_PAYLOAD_BYTES = 1_048_576;
export const MOBILE_MAX_SIGNATURE_LENGTH = 512;
export const MOBILE_MAX_OFFLINE_LEASE_TOKEN_LENGTH = 8_192;
export const MOBILE_MAX_CURSOR_LENGTH = 4_096;

export const MOBILE_OPERATION_ENTITY_TYPES = Object.freeze({
  WORK_ORDER_START: 'WorkOrder',
  WORK_ORDER_PAUSE: 'WorkOrder',
  WORK_ORDER_COMPLETION_SUBMIT: 'WorkOrder',
  CHECKLIST_ITEM_CAS: 'WorkOrderChecklist',
  MEASUREMENT_APPEND: 'Part',
  COMMENT_APPEND: 'WorkOrder',
  TIME_ENTRY_APPEND: 'WorkOrder',
  EVIDENCE_DESCRIPTOR_APPEND: 'WorkOrder',
  INVENTORY_CONSUMPTION_APPEND: 'WorkOrder',
} as const);

export function mobileExpectedEntityType(operationType: string): string | null {
  return Object.prototype.hasOwnProperty.call(MOBILE_OPERATION_ENTITY_TYPES, operationType)
    ? MOBILE_OPERATION_ENTITY_TYPES[operationType as keyof typeof MOBILE_OPERATION_ENTITY_TYPES]
    : null;
}

/*
 * Wire formats keep the exact acceptance rules the contract had under zod 3.
 * zod 4's `uuid()` enforces RFC 9562 version/variant nibbles, its `email()` and
 * `datetime()` use different patterns, and its `url()` trims and rewrites the
 * parsed value. `z.guid()` is zod 4's name for the zod 3 any-hex 8-4-4-4-12 rule; the
 * other legacy rules are spelled out below so the accepted set cannot drift.
 */
const UUIDSchema = z.guid();
const LEGACY_EMAIL_PATTERN = /^(?!\.)(?!.*\.\.)([A-Z0-9_'+\-\.]*)[A-Z0-9_+-]@([A-Z0-9][A-Z0-9\-]*\.)+[A-Z]{2,}$/i;
const EmailSchema = z.string().regex(LEGACY_EMAIL_PATTERN, 'Invalid email');
const LEGACY_DATE_PATTERN_SOURCE = '((\\d\\d[2468][048]|\\d\\d[13579][26]|\\d\\d0[48]|[02468][048]00|[13579][26]00)-02-29'
  + '|\\d{4}-((0[13578]|1[02])-(0[1-9]|[12]\\d|3[01])|(0[469]|11)-(0[1-9]|[12]\\d|30)|(02)-(0[1-9]|1\\d|2[0-8])))';
/** Seconds and fractions are optional; the offset colon is optional and its digits are not range-checked. */
const LEGACY_OFFSET_DATETIME_PATTERN = new RegExp(
  `^${LEGACY_DATE_PATTERN_SOURCE}T([01]\\d|2[0-3]):[0-5]\\d(:[0-5]\\d(\\.\\d+)?)?(Z|([+-]\\d{2}:?\\d{2}))$`,
);
const OffsetDateTimeSchema = z.string().regex(LEGACY_OFFSET_DATETIME_PATTERN, 'Invalid datetime');

function isParseableUrl(value: string): boolean {
  try {
    new URL(value);
    return true;
  } catch {
    return false;
  }
}

/** Accepts anything the WHATWG URL parser accepts and returns the input unchanged. */
const UrlStringSchema = z.string().refine(isParseableUrl, 'Invalid url');

/**
 * zod 3 `.int()` accepted every integral number; zod 4 `.int()` also rejects
 * integers beyond Number.MAX_SAFE_INTEGER. Fields without a safe upper bound
 * use this rule so their accepted range is unchanged.
 */
function integralNumber() {
  return z.number().refine(Number.isInteger, 'Expected integer, received float');
}

/**
 * zod 3 validated an own `__proto__` entry (as produced by JSON.parse) like any
 * other record entry before dropping it from the output. zod 4 skips it without
 * validation, so the entry is checked here and a hostile value still fails closed.
 */
function legacyRecord<Key extends z.core.$ZodRecordKey, Value extends z.ZodType>(keySchema: Key, valueSchema: Value) {
  return z.preprocess((input, context) => {
    const entry = input !== null && typeof input === 'object'
      ? Object.getOwnPropertyDescriptor(input, '__proto__')
      : undefined;
    if (entry && (!z.safeParse(keySchema, '__proto__').success || !z.safeParse(valueSchema, entry.value).success)) {
      context.addIssue({ code: 'custom', path: ['__proto__'], message: 'Invalid record entry' });
    }
    return input;
  }, z.record(keySchema, valueSchema));
}

const CanonicalUUIDSchema = UUIDSchema.refine((value) => value === value.toLowerCase(), 'Expected a lowercase UUID');
const SHA256Schema = z.string().regex(/^[a-f0-9]{64}$/, 'Expected a lowercase SHA-256 hash');
const NonEmptyStringSchema = z.string().trim().min(1);
const VersionSchema = z.number().int().min(1).max(2_147_483_647);
const BaseVersionSchema = NonEmptyStringSchema.max(256).nullable();
const OpaqueIdentifierSchema = z.string().min(1).max(512).regex(/^[\x21-\x7e]+$/, 'Expected an opaque identifier');
const CanonicalIdempotencyKeySchema = z.string()
  .min(16)
  .max(256)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/, 'Expected a canonical idempotency token');
const OpaqueCursorSchema = z.string()
  .min(1)
  .max(MOBILE_MAX_CURSOR_LENGTH)
  .regex(/^[\x21-\x7e]+$/, 'Expected an opaque cursor');
const BASE64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const BASE64URL_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

function hasCanonicalFinalSextet(value: string, alphabet: string): boolean {
  const remainder = value.length % 4;
  if (remainder === 0) return true;
  if (remainder === 1) return false;

  const finalSextet = alphabet.indexOf(value[value.length - 1]);
  if (finalSextet < 0) return false;
  return remainder === 2 ? (finalSextet & 0b1111) === 0 : (finalSextet & 0b11) === 0;
}

/**
 * Standard base64 uses canonical padding whenever the final quantum is short;
 * complete four-character quanta may be unpadded. Base64url is always unpadded.
 * Both forms must have zero unused bits in the final sextet.
 */
function isCanonicalBase64Signature(value: string): boolean {
  const firstPadding = value.indexOf('=');
  if (firstPadding >= 0) {
    const data = value.slice(0, firstPadding);
    const padding = value.slice(firstPadding);
    if (!/^[A-Za-z0-9+/]+$/.test(data) || !/^={1,2}$/.test(padding) || value.length % 4 !== 0) {
      return false;
    }
    if ((padding.length === 2 && data.length % 4 !== 2)
      || (padding.length === 1 && data.length % 4 !== 3)) {
      return false;
    }
    return hasCanonicalFinalSextet(data, BASE64_ALPHABET);
  }

  if (/^[A-Za-z0-9_-]+$/.test(value)) {
    return hasCanonicalFinalSextet(value, BASE64URL_ALPHABET);
  }

  return /^[A-Za-z0-9+/]+$/.test(value)
    && value.length % 4 === 0
    && hasCanonicalFinalSextet(value, BASE64_ALPHABET);
}

const DeviceSignatureSchema = z.string()
  .min(16)
  .max(MOBILE_MAX_SIGNATURE_LENGTH)
  .refine(isCanonicalBase64Signature, 'Expected canonical base64 or unpadded base64url signature');
const OfflineLeaseTokenSchema = z.string()
  .min(1)
  .max(MOBILE_MAX_OFFLINE_LEASE_TOKEN_LENGTH)
  .regex(/^[\x21-\x7e]+$/, 'Expected an opaque signed lease token');
const MimeTypeSchema = z.string()
  .regex(/^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/i, 'Expected a MIME type');

const ISO_TIMESTAMP_PATTERN = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;

/**
 * The wire format is an RFC 3339 timestamp with seconds and an explicit UTC
 * offset. Date-only, locale-specific, and space-separated client timestamps
 * are intentionally rejected to keep ordering and signatures deterministic.
 */
export const IsoTimestampSchema = z.string().superRefine((value, context) => {
  const match = ISO_TIMESTAMP_PATTERN.exec(value);
  if (!match || Number.isNaN(Date.parse(value))) {
    context.addIssue({ code: 'custom', message: 'Expected a parseable RFC 3339 timestamp' });
    return;
  }

  const [, year, month, day, hour, minute, second] = match;
  const calendarDate = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day)));
  if (
    calendarDate.getUTCFullYear() !== Number(year)
    || calendarDate.getUTCMonth() !== Number(month) - 1
    || calendarDate.getUTCDate() !== Number(day)
    || Number(hour) > 23
    || Number(minute) > 59
    || Number(second) > 59
  ) {
    context.addIssue({ code: 'custom', message: 'Expected a valid RFC 3339 timestamp' });
  }
});

type JsonPrimitive = boolean | null | number | string;
export type JsonValue = JsonPrimitive | JsonValue[] | { [key: string]: JsonValue };

const JsonValueSchema: z.ZodType<JsonValue> = z.lazy(() => z.union([
  z.string(),
  z.number().finite(),
  z.boolean(),
  z.null(),
  z.array(JsonValueSchema),
  legacyRecord(z.string(), JsonValueSchema),
]));

const JsonObjectSchema = legacyRecord(z.string(), JsonValueSchema);

function utf8ByteLength(value: JsonValue): number {
  return new TextEncoder().encode(JSON.stringify(value)).byteLength;
}

function addPayloadSizeIssue(value: JsonValue, context: z.RefinementCtx, label: string): void {
  if (utf8ByteLength(value) > MOBILE_MAX_PAYLOAD_BYTES) {
    context.addIssue({
      code: 'custom',
      message: `${label} must not exceed ${MOBILE_MAX_PAYLOAD_BYTES} UTF-8 bytes`,
    });
  }
}

function aggregatePayloadUtf8ByteLength(payloads: ReadonlyArray<JsonValue>): number {
  return payloads.reduce<number>((total, payload) => total + utf8ByteLength(payload), 0);
}

export const MobileRoleSchema = z.enum([
  'SUPER_ADMIN',
  'ADMIN',
  'MANAGER',
  'TECHNICIAN',
  'VIEWER',
  'REQUESTER',
]);

export const MobilePrincipalSnapshotSchema = z.object({
  protocolVersion: VersionSchema,
  schemaVersion: VersionSchema,
  companyId: UUIDSchema,
  principalId: UUIDSchema,
  email: EmailSchema,
  displayName: NonEmptyStringSchema.max(256),
  role: MobileRoleSchema,
  assignedFacilityIds: z.array(UUIDSchema).min(1).superRefine((facilityIds, context) => {
    if (new Set(facilityIds).size !== facilityIds.length) {
      context.addIssue({ code: 'custom', message: 'Assigned facilities must be unique' });
    }
  }),
  authzVersion: VersionSchema,
  issuedAt: IsoTimestampSchema,
}).strict();

export const FacilityCapabilityManifestSchema = z.object({
  protocolVersion: VersionSchema,
  schemaVersion: VersionSchema,
  companyId: UUIDSchema,
  facilityId: UUIDSchema,
  sector: NonEmptyStringSchema.max(128),
  capabilities: legacyRecord(NonEmptyStringSchema.max(128), z.boolean()),
  terminology: legacyRecord(NonEmptyStringSchema.max(128), NonEmptyStringSchema.max(256)),
  authzVersion: VersionSchema,
  issuedAt: IsoTimestampSchema,
}).strict();

export const MobileWorkspaceResponseSchema = z.object({
  workspaceToken: z.string().min(1),
  expiresInSeconds: integralNumber().positive(),
  next: z.literal('CHALLENGE'),
}).strict();

export const MobileChallengeResponseSchema = z.object({
  challenge: z.string().min(1),
  challengeToken: z.string().min(1),
  expiresInSeconds: integralNumber().positive(),
  integrityVerification: z.literal('METADATA_ONLY'),
}).strict();

export const MobileTokenResponseSchema = z.object({
  accessToken: z.string().min(1),
  refreshToken: z.string().min(1),
  tokenType: z.literal('Bearer'),
  expiresInSeconds: integralNumber().positive(),
}).strict();

export const MobileLoginResponseSchema = MobileTokenResponseSchema.extend({
  deviceId: UUIDSchema,
  deviceSessionId: UUIDSchema,
  integrityVerification: z.literal('METADATA_ONLY'),
}).strict();

export const MobilePrivacyLoginResponseSchema = z.object({
  privacyStatusToken: z.string().min(1),
  tokenType: z.literal('Bearer'),
  expiresInSeconds: integralNumber().positive(),
  access: z.literal('PRIVACY_STATUS_ONLY'),
}).strict();

export const MobileRefreshResponseSchema = MobileTokenResponseSchema;

export const MobileDeviceRegistrationResponseSchema = z.object({
  deviceId: UUIDSchema,
  status: z.literal('ACTIVE'),
}).strict();

export const MobileDeviceRevocationResponseSchema = z.object({
  revoked: z.literal(true),
}).strict();

export const MobileCurrentPrincipalDeviceSchema = z.object({
  deviceId: UUIDSchema,
  deviceName: NonEmptyStringSchema.max(160),
  platform: z.enum(['IOS', 'ANDROID']),
  osVersion: NonEmptyStringSchema.max(80).nullable(),
  appVersion: NonEmptyStringSchema.max(80).nullable(),
  registeredAt: IsoTimestampSchema,
  lastSeenAt: IsoTimestampSchema.nullable(),
  isCurrent: z.boolean(),
  status: z.literal('ACTIVE'),
}).strict();

export const MobileDeviceListResponseSchema = z.object({
  devices: z.array(MobileCurrentPrincipalDeviceSchema).max(50),
}).strict().superRefine((response, context) => {
  const ids = new Set(response.devices.map((device) => device.deviceId));
  if (ids.size !== response.devices.length) {
    context.addIssue({
      code: 'custom',
      path: ['devices'],
      message: 'Mobile device identities must be unique',
    });
  }
  if (response.devices.filter((device) => device.isCurrent).length !== 1) {
    context.addIssue({
      code: 'custom',
      path: ['devices'],
      message: 'Exactly one mobile device must be current',
    });
  }
});

export const MobileAccountAccessStateSchema = z.enum([
  'ACTIVE',
  'TRIAL',
  'READ_ONLY_GRACE',
  'EMAIL_UNVERIFIED',
  'PENDING_ADMIN_APPROVAL',
  'TRIAL_ENDED',
  'SUSPENDED',
  'USER_INACTIVE',
]);

export const MobileAccountAccessModeSchema = z.enum(['FULL', 'READ_ONLY', 'BLOCKED']);

export const MobileAccountAccessRevisionSchema = z.string().length(64).regex(/^[a-f0-9]{64}$/);

const NormalizedSupportEmailSchema = EmailSchema.refine(
  (value) => value === value.trim().toLowerCase(),
  'Expected a normalized support email',
);
const NormalizedSupportUrlSchema = UrlStringSchema.superRefine((value, context) => {
  let normalized: URL;
  try {
    normalized = new URL(value);
  } catch {
    context.addIssue({ code: 'custom', message: 'Expected a normalized support URL' });
    return;
  }
  if (!['http:', 'https:'].includes(normalized.protocol)
    || normalized.username
    || normalized.password
    || normalized.toString() !== value) {
    context.addIssue({ code: 'custom', message: 'Expected a normalized HTTP(S) support URL' });
  }
});

export const MobileAccountAccessDatesSchema = z.object({
  trialStartedAt: IsoTimestampSchema.nullable(),
  trialEndsAt: IsoTimestampSchema.nullable(),
  readOnlyEndsAt: IsoTimestampSchema.nullable(),
}).strict().superRefine((dates, context) => {
  if ((dates.trialStartedAt === null) !== (dates.trialEndsAt === null)) {
    context.addIssue({ code: 'custom', message: 'Trial dates must both be present or both be null' });
    return;
  }
  if (dates.trialStartedAt !== null
    && dates.trialEndsAt !== null
    && Date.parse(dates.trialEndsAt) <= Date.parse(dates.trialStartedAt)) {
    context.addIssue({ code: 'custom', path: ['trialEndsAt'], message: 'Trial end must be after trial start' });
  }
});

const MobileTrialAccountAccessDatesSchema = MobileAccountAccessDatesSchema.superRefine((dates, context) => {
  if (dates.trialStartedAt === null) {
    context.addIssue({ code: 'custom', path: ['trialStartedAt'], message: 'Trial start is required' });
  }
  if (dates.trialEndsAt === null) {
    context.addIssue({ code: 'custom', path: ['trialEndsAt'], message: 'Trial end is required' });
  }
});

const MobileGraceAccountAccessDatesSchema = MobileAccountAccessDatesSchema.superRefine((dates, context) => {
  if (dates.readOnlyEndsAt === null) {
    context.addIssue({ code: 'custom', path: ['readOnlyEndsAt'], message: 'Read-only end is required' });
  }
});

export const MobileAccountSupportSchema = z.object({
  email: NormalizedSupportEmailSchema.nullable(),
  url: NormalizedSupportUrlSchema.nullable(),
}).strict();

const MobileAccountAccessBaseSchema = z.object({
  dates: MobileAccountAccessDatesSchema,
  support: MobileAccountSupportSchema,
  checkoutEnabled: z.literal(false),
});

export const MobileAccountAccessSchema = z.discriminatedUnion('state', [
  MobileAccountAccessBaseSchema.extend({ state: z.literal('ACTIVE'), mode: z.literal('FULL') }).strict(),
  MobileAccountAccessBaseSchema.extend({
    state: z.literal('TRIAL'), mode: z.literal('FULL'), dates: MobileTrialAccountAccessDatesSchema,
  }).strict(),
  MobileAccountAccessBaseSchema.extend({
    state: z.literal('READ_ONLY_GRACE'), mode: z.literal('READ_ONLY'), dates: MobileGraceAccountAccessDatesSchema,
  }).strict(),
  MobileAccountAccessBaseSchema.extend({ state: z.literal('EMAIL_UNVERIFIED'), mode: z.literal('BLOCKED') }).strict(),
  MobileAccountAccessBaseSchema.extend({ state: z.literal('PENDING_ADMIN_APPROVAL'), mode: z.literal('BLOCKED') }).strict(),
  MobileAccountAccessBaseSchema.extend({ state: z.literal('TRIAL_ENDED'), mode: z.literal('BLOCKED') }).strict(),
  MobileAccountAccessBaseSchema.extend({ state: z.literal('SUSPENDED'), mode: z.literal('BLOCKED') }).strict(),
  MobileAccountAccessBaseSchema.extend({ state: z.literal('USER_INACTIVE'), mode: z.literal('BLOCKED') }).strict(),
]);

type MobileAccountAccessValue = z.infer<typeof MobileAccountAccessSchema>;
type MobileSessionAccountAccess = Extract<MobileAccountAccessValue, { mode: 'FULL' | 'READ_ONLY' }>;
type MobileFullAccountAccess = Extract<MobileAccountAccessValue, { mode: 'FULL' }>;
type MobileBlockedAccountAccess = Extract<MobileAccountAccessValue, { mode: 'BLOCKED' }>;

const MobileSessionAccountAccessSchema = MobileAccountAccessSchema.refine(
  (value): value is MobileSessionAccountAccess => value.mode !== 'BLOCKED',
  { path: ['mode'], message: 'A session requires full or read-only account access' },
);

const MobileFullAccountAccessSchema = MobileAccountAccessSchema.refine(
  (value): value is MobileFullAccountAccess => value.mode === 'FULL',
  { path: ['mode'], message: 'An offline lease requires full account access' },
);

const MobileBlockedAccountAccessSchema = MobileAccountAccessSchema.refine(
  (value): value is MobileBlockedAccountAccess => value.mode === 'BLOCKED',
  { path: ['mode'], message: 'Restricted login requires blocked account access' },
);

const MobileLoginV2SessionResponseSchema = MobileLoginResponseSchema.extend({
  outcome: z.literal('SESSION'),
  accountAccess: MobileSessionAccountAccessSchema,
  accountAccessRevision: MobileAccountAccessRevisionSchema,
}).strict();

const MobileLoginV2RestrictedResponseSchema = z.object({
  outcome: z.literal('RESTRICTED'),
  accountAccess: MobileBlockedAccountAccessSchema,
  accountAccessRevision: MobileAccountAccessRevisionSchema,
}).strict();

const MobileLoginV2PrivacyResponseSchema = MobilePrivacyLoginResponseSchema.extend({
  outcome: z.literal('PRIVACY_ONLY'),
}).strict();

export const MobileLoginV2ResponseSchema = z.union([
  MobileLoginV2SessionResponseSchema,
  MobileLoginV2RestrictedResponseSchema,
  MobileLoginV2PrivacyResponseSchema,
]);

export const MobileRefreshV2ResponseSchema = MobileRefreshResponseSchema.extend({
  accountAccess: MobileSessionAccountAccessSchema,
  accountAccessRevision: MobileAccountAccessRevisionSchema,
}).strict();

export type MobileAccountAccessState = z.infer<typeof MobileAccountAccessStateSchema>;
export type MobileAccountAccessMode = z.infer<typeof MobileAccountAccessModeSchema>;
export type MobileAccountAccess = z.infer<typeof MobileAccountAccessSchema>;

export const OfflineAuthorizationLeaseSchema = z.object({
  protocolVersion: VersionSchema,
  schemaVersion: VersionSchema,
  leaseId: UUIDSchema,
  companyId: UUIDSchema,
  principalId: UUIDSchema,
  facilityId: UUIDSchema,
  deviceId: UUIDSchema,
  authzVersion: VersionSchema,
  issuedAt: IsoTimestampSchema,
  expiresAt: IsoTimestampSchema,
  allowedOperationTypes: z.array(NonEmptyStringSchema.max(128)).min(1),
}).strict().superRefine((lease, context) => {
  if (Date.parse(lease.expiresAt) <= Date.parse(lease.issuedAt)) {
    context.addIssue({ code: 'custom', path: ['expiresAt'], message: 'Lease expiry must be after issuance' });
  }
  if (new Set(lease.allowedOperationTypes).size !== lease.allowedOperationTypes.length) {
    context.addIssue({ code: 'custom', path: ['allowedOperationTypes'], message: 'Allowed operation types must be unique' });
  }
});

export const MobileFacilityEntrySchema = z.object({
  id: UUIDSchema,
  name: z.string().min(1),
  manifest: FacilityCapabilityManifestSchema,
}).strict();

export const MobileMeResponseSchema = z.object({
  principal: MobilePrincipalSnapshotSchema,
  facilities: z.array(MobileFacilityEntrySchema),
  authorizationRevision: z.string().min(1),
  protocolSupport: z.object({
    current: integralNumber(),
    minimum: integralNumber(),
    supported: z.array(integralNumber()),
  }).strict(),
  killSwitches: z.object({
    mobileAccessDisabled: z.boolean(),
    offlineWritesDisabled: z.boolean(),
    pushRegistrationDisabled: z.boolean(),
    pushDeliveryDisabled: z.boolean(),
    fieldOperationsDisabled: z.boolean(),
    realtimeDisabled: z.boolean(),
  }).strict(),
  deliveryReadiness: z.object({
    pushProviderVerified: z.boolean(),
    integrityProviderVerified: z.boolean(),
  }).strict(),
  offlineLeasePolicy: z.object({
    defaultDays: integralNumber().positive(),
    maximumDays: integralNumber().positive(),
    requiresCurrentAuthorization: z.boolean(),
  }).strict(),
}).strict();

const MobileMeV2BaseResponseSchema = MobileMeResponseSchema.extend({
  accountAccess: MobileSessionAccountAccessSchema,
  accountAccessRevision: MobileAccountAccessRevisionSchema,
}).strict();

export const MobileLeaseResponseSchema = z.object({
  lease: OfflineAuthorizationLeaseSchema,
  leaseToken: z.string().min(1),
  authorizationRevision: z.string().min(1),
}).strict();

export const MobileLeaseV2ResponseSchema = MobileLeaseResponseSchema.extend({
  accountAccess: MobileFullAccountAccessSchema,
  accountAccessRevision: MobileAccountAccessRevisionSchema,
}).strict();

export const MobileBootstrapResponseSchema = MobileMeResponseSchema.extend({
  leases: z.array(MobileLeaseResponseSchema),
}).strict();

function sameMobileAccountAccess(
  left: z.infer<typeof MobileAccountAccessSchema>,
  right: z.infer<typeof MobileAccountAccessSchema>,
): boolean {
  return left.state === right.state
    && left.mode === right.mode
    && left.checkoutEnabled === right.checkoutEnabled
    && left.dates.trialStartedAt === right.dates.trialStartedAt
    && left.dates.trialEndsAt === right.dates.trialEndsAt
    && left.dates.readOnlyEndsAt === right.dates.readOnlyEndsAt
    && left.support.email === right.support.email
    && left.support.url === right.support.url;
}

const MOBILE_AUTHORITY_GRAPH_MISMATCH = 'Mobile authority graph is inconsistent';

function isMobileMeAuthorityGraphCoherent(
  value: z.infer<typeof MobileMeV2BaseResponseSchema>,
): boolean {
  const { principal } = value;
  const assignedFacilityIds = new Set(principal.assignedFacilityIds);
  const facilityIds = new Set(value.facilities.map((facility) => facility.id));

  if (assignedFacilityIds.size !== principal.assignedFacilityIds.length
    || facilityIds.size !== value.facilities.length
    || facilityIds.size !== assignedFacilityIds.size) {
    return false;
  }

  for (const facilityId of assignedFacilityIds) {
    if (!facilityIds.has(facilityId)) return false;
  }

  return value.facilities.every(({ id, manifest }) => id === manifest.facilityId
    && manifest.companyId === principal.companyId
    && manifest.authzVersion === principal.authzVersion
    && manifest.protocolVersion === principal.protocolVersion
    && manifest.schemaVersion === principal.schemaVersion);
}

function addMobileAuthorityGraphIssue(context: z.RefinementCtx): void {
  context.addIssue({
    code: 'custom',
    message: MOBILE_AUTHORITY_GRAPH_MISMATCH,
  });
}

export const MobileMeV2ResponseSchema = MobileMeV2BaseResponseSchema.superRefine((value, context) => {
  if (!isMobileMeAuthorityGraphCoherent(value)) addMobileAuthorityGraphIssue(context);
});

const MobileBootstrapV2BaseResponseSchema = MobileMeV2BaseResponseSchema.extend({
  leases: z.array(MobileLeaseV2ResponseSchema),
}).strict();

function isMobileBootstrapAuthorityGraphCoherent(
  value: z.infer<typeof MobileBootstrapV2BaseResponseSchema>,
): boolean {
  if (!isMobileMeAuthorityGraphCoherent(value)
    || (value.accountAccess.mode !== 'FULL' && value.leases.length > 0)) {
    return false;
  }

  const facilityIds = new Set(value.facilities.map((facility) => facility.id));
  const expectedDeviceId = value.leases[0]?.lease.deviceId;

  return value.leases.every((leaseResponse) => {
    const { lease } = leaseResponse;
    return leaseResponse.authorizationRevision === value.authorizationRevision
      && leaseResponse.accountAccessRevision === value.accountAccessRevision
      && sameMobileAccountAccess(leaseResponse.accountAccess, value.accountAccess)
      && lease.companyId === value.principal.companyId
      && lease.principalId === value.principal.principalId
      && lease.authzVersion === value.principal.authzVersion
      && lease.protocolVersion === value.principal.protocolVersion
      && lease.schemaVersion === value.principal.schemaVersion
      && facilityIds.has(lease.facilityId)
      && lease.deviceId === expectedDeviceId;
  });
}

export const MobileBootstrapV2ResponseSchema = MobileBootstrapV2BaseResponseSchema.superRefine((value, context) => {
  if (!isMobileBootstrapAuthorityGraphCoherent(value)) addMobileAuthorityGraphIssue(context);
});

export enum MobileOperationState {
  DRAFT = 'DRAFT',
  QUEUED = 'QUEUED',
  ACCEPTED = 'ACCEPTED',
  APPLIED = 'APPLIED',
  RETRYABLE = 'RETRYABLE',
  CONFLICT = 'CONFLICT',
  REJECTED = 'REJECTED',
  QUARANTINED = 'QUARANTINED',
}

export const MobileOperationStateSchema = z.enum(MobileOperationState);

export const MobileOperationEnvelopeSchema = z.object({
  protocolVersion: VersionSchema,
  schemaVersion: VersionSchema,
  opId: UUIDSchema,
  batchId: UUIDSchema,
  deviceId: UUIDSchema,
  principalId: UUIDSchema,
  companyId: UUIDSchema,
  facilityId: UUIDSchema,
  authzVersion: VersionSchema,
  operationType: NonEmptyStringSchema.max(128),
  entityType: NonEmptyStringSchema.max(128),
  entityId: UUIDSchema,
  correctionForOperationId: UUIDSchema.optional(),
  baseVersion: BaseVersionSchema,
  clientTimestamp: IsoTimestampSchema,
  payloadHash: SHA256Schema,
  dependencyIds: z.array(UUIDSchema).max(MOBILE_MAX_BATCH_OPERATIONS),
  idempotencyKey: NonEmptyStringSchema.max(256),
  deviceSignature: DeviceSignatureSchema,
  payload: JsonObjectSchema,
  state: z.literal(MobileOperationState.QUEUED),
}).strict().superRefine((operation, context) => {
  if (operation.dependencyIds.includes(operation.opId)) {
    context.addIssue({ code: 'custom', path: ['dependencyIds'], message: 'An operation cannot depend on itself' });
  }
  if (new Set(operation.dependencyIds).size !== operation.dependencyIds.length) {
    context.addIssue({ code: 'custom', path: ['dependencyIds'], message: 'Operation dependencies must be unique' });
  }
  addPayloadSizeIssue(operation.payload, context, 'Operation payload');
});

function hasDependencyCycle(operations: ReadonlyArray<MobileOperationEnvelope>): boolean {
  const dependenciesByOperation = new Map(operations.map((operation) => [operation.opId, operation.dependencyIds]));
  const visiting = new Set<string>();
  const visited = new Set<string>();

  const visit = (opId: string): boolean => {
    if (visiting.has(opId)) return true;
    if (visited.has(opId)) return false;

    visiting.add(opId);
    const dependencies = dependenciesByOperation.get(opId) ?? [];
    for (const dependency of dependencies) {
      if (visit(dependency)) return true;
    }
    visiting.delete(opId);
    visited.add(opId);
    return false;
  };

  return operations.some((operation) => visit(operation.opId));
}

export const MobileSyncBatchRequestSchema = z.object({
  protocolVersion: VersionSchema,
  schemaVersion: VersionSchema,
  batchId: UUIDSchema,
  deviceId: UUIDSchema,
  principalId: UUIDSchema,
  companyId: UUIDSchema,
  facilityId: UUIDSchema,
  authzVersion: VersionSchema,
  offlineLeaseToken: OfflineLeaseTokenSchema,
  clientTimestamp: IsoTimestampSchema,
  operations: z.array(MobileOperationEnvelopeSchema).min(1).max(MOBILE_MAX_BATCH_OPERATIONS),
}).strict().superRefine((batch, context) => {
  const operationIds = new Set(batch.operations.map((operation) => operation.opId));
  if (operationIds.size !== batch.operations.length) {
    context.addIssue({ code: 'custom', path: ['operations'], message: 'Operation IDs must be unique within a batch' });
  }

  for (const [index, operation] of batch.operations.entries()) {
    const consistencyFields = [
      'protocolVersion',
      'schemaVersion',
      'batchId',
      'deviceId',
      'principalId',
      'companyId',
      'facilityId',
      'authzVersion',
    ] as const;
    for (const field of consistencyFields) {
      if (operation[field] !== batch[field]) {
        context.addIssue({
          code: 'custom',
          path: ['operations', index, field],
          message: `Operation ${field} must match the batch`,
        });
      }
    }

    for (const dependency of operation.dependencyIds) {
      if (!operationIds.has(dependency)) {
        context.addIssue({
          code: 'custom',
          path: ['operations', index, 'dependencyIds'],
          message: 'Operation dependencies must reference operations in the same batch',
        });
      }
    }
  }

  if (hasDependencyCycle(batch.operations)) {
    context.addIssue({ code: 'custom', path: ['operations'], message: 'Operation dependencies must not contain a cycle' });
  }

  if (aggregatePayloadUtf8ByteLength(batch.operations.map((operation) => operation.payload)) > MOBILE_MAX_PAYLOAD_BYTES) {
    context.addIssue({
      code: 'custom',
      path: ['operations'],
      message: `Batch payloads must not exceed ${MOBILE_MAX_PAYLOAD_BYTES} UTF-8 bytes`,
    });
  }
});

export const MobileSyncBatchStatusRequestSchema = z.object({
  batchId: UUIDSchema,
}).strict();

const QueryLimitSchema = z.preprocess(
  (value) => (typeof value === 'string' && /^[0-9]+$/.test(value) ? Number(value) : value),
  z.number().int().min(1).max(200),
);

export const MobileSyncChangesRequestSchema = z.object({
  cursor: OpaqueCursorSchema.optional(),
  limit: QueryLimitSchema.optional(),
}).strict();

export const CanonicalApiErrorSchema = z.object({
  error: z.object({
    code: z.string().regex(/^[A-Z][A-Z0-9_]*$/, 'Expected an uppercase error code'),
    message: NonEmptyStringSchema.max(1_000),
    details: JsonObjectSchema.optional(),
  }).strict(),
}).strict();

export const MobileOperationResultSchema = z.object({
  protocolVersion: VersionSchema,
  schemaVersion: VersionSchema,
  opId: UUIDSchema,
  state: MobileOperationStateSchema,
  receiptId: UUIDSchema.optional(),
  serverVersion: NonEmptyStringSchema.max(256).optional(),
  retryAfterSeconds: z.number().int().min(0).max(300).optional(),
  error: CanonicalApiErrorSchema.shape.error.optional(),
  processedAt: IsoTimestampSchema,
}).strict();

export const MobileSyncBatchReceiptResponseSchema = z.object({
  protocolVersion: VersionSchema,
  schemaVersion: VersionSchema,
  batchId: UUIDSchema,
  status: z.string().min(1),
  replayed: z.boolean().optional(),
  operations: z.array(MobileOperationResultSchema),
}).strict();

export const MobileChangeSequenceSchema = z.string().superRefine((value, context) => {
  if (value.length > 19 || !/^[1-9][0-9]*$/.test(value)) {
    context.addIssue({ code: 'custom', message: 'Expected a positive decimal sequence' });
    return;
  }

  if (BigInt(value) > 9_223_372_036_854_775_807n) {
    context.addIssue({ code: 'custom', message: 'Sequence exceeds PostgreSQL BIGINT' });
  }
});

export const MobileChangeEventSchema = z.object({
  sequence: MobileChangeSequenceSchema,
  changeId: UUIDSchema,
  companyId: UUIDSchema,
  facilityId: UUIDSchema,
  entityType: NonEmptyStringSchema.max(128),
  entityId: UUIDSchema,
  serverVersion: NonEmptyStringSchema.max(256),
  tombstone: z.boolean(),
  payload: JsonObjectSchema,
  changedAt: IsoTimestampSchema,
}).strict().superRefine((change, context) => {
  addPayloadSizeIssue(change.payload, context, 'Change payload');
});

export const MobileChangePageSchema = z.object({
  protocolVersion: VersionSchema,
  schemaVersion: VersionSchema,
  cursor: OpaqueCursorSchema.nullable(),
  nextCursor: OpaqueCursorSchema.nullable(),
  changes: z.array(MobileChangeEventSchema),
}).strict();

export enum MobileAttachmentState {
  STAGED = 'STAGED',
  UPLOADING = 'UPLOADING',
  UPLOADED = 'UPLOADED',
  PENDING_SCAN = 'PENDING_SCAN',
  SCANNING = 'SCANNING',
  QUARANTINED = 'QUARANTINED',
  AVAILABLE = 'AVAILABLE',
  REJECTED = 'REJECTED',
}

export enum MobileEvidenceKind {
  PHOTO = 'PHOTO',
  FILE = 'FILE',
  SIGNATURE = 'SIGNATURE',
}

export const MobileEvidenceKindSchema = z.enum(MobileEvidenceKind);

const MOBILE_V2_EVIDENCE_MIME_TYPES: Readonly<Record<MobileEvidenceKind, string>> = Object.freeze({
  [MobileEvidenceKind.PHOTO]: 'image/jpeg',
  [MobileEvidenceKind.FILE]: 'application/pdf',
  [MobileEvidenceKind.SIGNATURE]: 'image/png',
});

function addEvidenceKindIssues(
  value: { protocolVersion: number; evidenceKind?: MobileEvidenceKind; mimeType: string },
  context: z.RefinementCtx,
): void {
  if (value.protocolVersion >= 2) {
    if (!value.evidenceKind) {
      context.addIssue({
        code: 'custom',
        path: ['evidenceKind'],
        message: 'Protocol v2 requires an evidence kind',
      });
      return;
    }
    if (MOBILE_V2_EVIDENCE_MIME_TYPES[value.evidenceKind] !== value.mimeType) {
      context.addIssue({
        code: 'custom',
        path: ['mimeType'],
        message: 'Evidence MIME type does not match its kind',
      });
    }
  } else if (value.evidenceKind !== undefined) {
    context.addIssue({
      code: 'custom',
      path: ['evidenceKind'],
      message: 'Protocol v1 preserves the legacy attachment shape',
    });
  }
}

export const MobileAttachmentInitRequestSchema = z.object({
  protocolVersion: VersionSchema,
  schemaVersion: VersionSchema,
  clientEvidenceId: CanonicalUUIDSchema.optional(),
  idempotencyKey: CanonicalIdempotencyKeySchema.optional(),
  facilityId: UUIDSchema,
  entityType: NonEmptyStringSchema.max(128),
  entityId: UUIDSchema,
  fileName: NonEmptyStringSchema.max(255),
  evidenceKind: MobileEvidenceKindSchema.optional(),
  mimeType: MimeTypeSchema,
  byteSize: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
  sha256: SHA256Schema,
}).strict().superRefine((request, context) => {
  addEvidenceKindIssues(request, context);
  if (request.protocolVersion >= 2) {
    if (!request.clientEvidenceId) {
      context.addIssue({
        code: 'custom',
        path: ['clientEvidenceId'],
        message: 'Protocol v2 requires a client evidence ID',
      });
    }
    if (!request.idempotencyKey) {
      context.addIssue({
        code: 'custom',
        path: ['idempotencyKey'],
        message: 'Protocol v2 requires an idempotency key',
      });
    }
  }
});

const MobileCompletedPartSchema = z.object({
  partNumber: z.number().int().min(1).max(10_000),
  etag: NonEmptyStringSchema.max(1_024),
}).strict();

export const MobileAttachmentCompleteRequestSchema = z.object({
  attachmentId: OpaqueIdentifierSchema,
  uploadId: OpaqueIdentifierSchema,
  parts: z.array(MobileCompletedPartSchema).min(1).max(10_000),
}).strict().superRefine((request, context) => {
  for (let index = 1; index < request.parts.length; index += 1) {
    if (request.parts[index].partNumber <= request.parts[index - 1].partNumber) {
      context.addIssue({
        code: 'custom',
        path: ['parts', index, 'partNumber'],
        message: 'Multipart parts must have unique, strictly increasing part numbers',
      });
    }
  }
});

export const MobileDeletionRequestCreateSchema = z.object({
  protocolVersion: VersionSchema,
  schemaVersion: VersionSchema,
  confirmation: z.literal('DELETE_MY_ACCOUNT'),
  currentPassword: z.string().min(1).max(1_024),
  reason: NonEmptyStringSchema.max(1_000).optional(),
}).strict();

export const MobileDeletionRequestQuerySchema = z.object({}).strict();

export const MobileAttachmentDescriptorSchema = z.object({
  protocolVersion: VersionSchema,
  schemaVersion: VersionSchema,
  attachmentId: UUIDSchema,
  companyId: UUIDSchema,
  facilityId: UUIDSchema,
  entityType: NonEmptyStringSchema.max(128),
  entityId: UUIDSchema,
  fileName: NonEmptyStringSchema.max(255),
  evidenceKind: MobileEvidenceKindSchema.optional(),
  mimeType: MimeTypeSchema,
  byteSize: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
  sha256: SHA256Schema,
  state: z.enum(MobileAttachmentState),
  createdAt: IsoTimestampSchema,
}).strict().superRefine(addEvidenceKindIssues);

const MobileMultipartIntentPartSchema = z.object({
  partNumber: z.number().int().min(1).max(10_000),
  byteStart: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional(),
  byteEndExclusive: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER).optional(),
  byteLength: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER).optional(),
  url: UrlStringSchema.refine((value) => value.startsWith('https://')),
  headers: legacyRecord(z.string(), z.string()).optional(),
}).strict().superRefine((part, context) => {
  const rangeValues = [part.byteStart, part.byteEndExclusive, part.byteLength];
  const present = rangeValues.filter((value) => value !== undefined).length;
  if (present !== 0 && present !== rangeValues.length) {
    context.addIssue({ code: 'custom', message: 'Multipart range fields must be supplied together' });
  }
  if (present === rangeValues.length
    && part.byteEndExclusive! - part.byteStart! !== part.byteLength) {
    context.addIssue({
      code: 'custom',
      path: ['byteLength'],
      message: 'Multipart byte length must equal its exclusive range',
    });
  }
});

export const MobileMultipartIntentSchema = z.object({
  uploadId: z.string().min(1).max(4_096),
  expiresAt: OffsetDateTimeSchema,
  parts: z.array(MobileMultipartIntentPartSchema).min(1).max(10_000),
}).strict().superRefine((intent, context) => {
  const hasRanges = intent.parts[0]?.byteStart !== undefined;
  for (let index = 0; index < intent.parts.length; index += 1) {
    const part = intent.parts[index];
    if (part.partNumber !== index + 1) {
      context.addIssue({
        code: 'custom',
        path: ['parts', index, 'partNumber'],
        message: 'Multipart parts must be ordered and contiguous from part one',
      });
    }
    if ((part.byteStart !== undefined) !== hasRanges) {
      context.addIssue({
        code: 'custom',
        path: ['parts', index],
        message: 'Multipart range manifest must be consistently present',
      });
    }
    if (hasRanges) {
      const expectedStart = index === 0 ? 0 : intent.parts[index - 1].byteEndExclusive;
      if (part.byteStart !== expectedStart) {
        context.addIssue({
          code: 'custom',
          path: ['parts', index, 'byteStart'],
          message: 'Multipart byte ranges must be contiguous from zero',
        });
      }
    }
  }
});

export const MobileAttachmentInitResponseSchema = z.object({
  descriptor: MobileAttachmentDescriptorSchema,
  multipartIntent: MobileMultipartIntentSchema.nullable(),
  initializationStatus: z.enum(['READY', 'PENDING', 'TERMINAL']),
  retryable: z.boolean(),
  retryAfterSeconds: integralNumber().positive().optional(),
}).strict().superRefine((response, context) => {
  const parts = response.multipartIntent?.parts;
  // An empty manifest is already rejected by the parts .min(1) issue; the
  // range checks below index the last part and must not run on it.
  if (!parts || parts.length === 0) return;
  if (response.descriptor.protocolVersion >= 2) {
    if (parts.some((part) => part.byteStart === undefined
      || part.byteEndExclusive === undefined || part.byteLength === undefined)) {
      context.addIssue({
        code: 'custom',
        path: ['multipartIntent', 'parts'],
        message: 'Protocol v2 requires an exact multipart byte-range manifest',
      });
      return;
    }
    if (parts[parts.length - 1].byteEndExclusive !== response.descriptor.byteSize) {
      context.addIssue({
        code: 'custom',
        path: ['multipartIntent', 'parts', parts.length - 1, 'byteEndExclusive'],
        message: 'Multipart range manifest must cover the declared attachment size',
      });
    }
  } else if (parts.some((part) => part.byteStart !== undefined
    || part.byteEndExclusive !== undefined || part.byteLength !== undefined)) {
    context.addIssue({
      code: 'custom',
      path: ['multipartIntent', 'parts'],
      message: 'Protocol v1 preserves the legacy multipart intent shape',
    });
  }
});

export const MobileAttachmentScannerStatusSchema = z.enum([
  'NOT_RUN',
  'CLEAN',
  'MALICIOUS',
  'PENDING',
  'UNAVAILABLE',
]);

export const MobileAttachmentResponseStateSchema = z.enum([
  'STAGED',
  'UPLOADING',
  'UPLOADED',
  'PENDING_SCAN',
  'SCANNING',
  'QUARANTINED',
  'AVAILABLE',
  'REJECTED',
]);

export const MobileAttachmentCompleteResponseSchema = z.object({
  attachmentId: UUIDSchema,
  state: MobileAttachmentResponseStateSchema,
  scannerStatus: MobileAttachmentScannerStatusSchema,
  available: z.boolean(),
}).strict().superRefine((receipt, context) => {
  if (receipt.available !== (receipt.state === 'AVAILABLE')) {
    context.addIssue({
      code: 'custom',
      path: ['available'],
      message: 'Availability must match server state',
    });
  }
  if (receipt.state === 'AVAILABLE' && receipt.scannerStatus !== 'CLEAN') {
    context.addIssue({
      code: 'custom',
      path: ['scannerStatus'],
      message: 'Available evidence must be scanner-clean',
    });
  }
});

export enum MobilePushPlatform {
  APNS = 'APNS',
  FCM = 'FCM',
}

export const MobilePushRegistrationSchema = z.object({
  protocolVersion: VersionSchema,
  schemaVersion: VersionSchema,
  deviceId: UUIDSchema,
  platform: z.enum(MobilePushPlatform),
  token: NonEmptyStringSchema.max(4_096),
  registeredAt: IsoTimestampSchema,
}).strict();



const MobileFieldPrioritySchema = z.enum(['LOW', 'MEDIUM', 'HIGH', 'CRITICAL']);
const MobileFieldLimitSchema = z.preprocess(
  (value) => typeof value === 'string' && /^[1-9][0-9]*$/.test(value) ? Number(value) : value,
  z.number().int().min(1).max(50),
);

/** Client assertions accepted by the role-gated maintenance-request boundary. */
export const MobileFieldRequestCreateSchema = z.object({
  protocolVersion: VersionSchema,
  schemaVersion: VersionSchema,
  requestId: UUIDSchema,
  facilityId: UUIDSchema,
  title: NonEmptyStringSchema.max(160),
  description: NonEmptyStringSchema.max(5_000),
  priority: MobileFieldPrioritySchema,
  assetId: UUIDSchema.nullable(),
}).strict();

export const MobileFieldListQuerySchema = z.object({
  facilityId: UUIDSchema,
  limit: MobileFieldLimitSchema.default(20),
}).strict();

export const MobileAssetSearchQuerySchema = z.object({
  facilityId: UUIDSchema,
  query: z.string().trim().max(100).default(''),
  limit: MobileFieldLimitSchema.default(20),
}).strict();

export const MobileInboxQuerySchema = MobileFieldListQuerySchema;

export const MobileSyncRecoveryActionSchema = z.enum(['RETRY', 'DEFER', 'CORRECT', 'OMIT']);
const MobileSyncRecoveryExpectedStateSchema = z.enum(['RETRYABLE', 'CONFLICT', 'REJECTED', 'QUARANTINED']);
const MobileSyncRecoveryCommandBase = {
  protocolVersion: VersionSchema,
  schemaVersion: VersionSchema,
  facilityId: UUIDSchema,
  operationId: UUIDSchema,
  expectedState: MobileSyncRecoveryExpectedStateSchema,
  expectedBaseVersion: BaseVersionSchema,
  idempotencyKey: CanonicalIdempotencyKeySchema,
};

/**
 * Online-only recovery intent. The client never supplies replacement domain
 * payloads, role/capability assertions, or ownership fields; the server
 * revalidates the stored typed operation against current authoritative state.
 */
export const MobileSyncRecoveryCommandSchema = z.discriminatedUnion('action', [
  z.object({ ...MobileSyncRecoveryCommandBase, action: z.literal('RETRY') }).strict(),
  z.object({
    ...MobileSyncRecoveryCommandBase,
    action: z.literal('DEFER'),
    deferUntil: IsoTimestampSchema,
  }).strict(),
  z.object({ ...MobileSyncRecoveryCommandBase, action: z.literal('CORRECT') }).strict(),
  z.object({ ...MobileSyncRecoveryCommandBase, action: z.literal('OMIT') }).strict(),
]);

export const MobileMyWorkQuerySchema = z.object({
  facilityId: UUIDSchema,
  cursor: OpaqueCursorSchema.optional(),
  limit: MobileFieldLimitSchema.default(20),
}).strict();

export const MobileMyWorkSnapshotPayloadSchema = z.object({
  snapshot: z.literal(true),
  projection: z.enum(['ASSIGNED_WORK', 'OWN_REQUEST', 'FACILITY_WORK']),
  companyId: UUIDSchema,
  principalId: UUIDSchema,
  facilityId: UUIDSchema,
  workOrderId: UUIDSchema,
  baseVersion: NonEmptyStringSchema.max(256),
  title: NonEmptyStringSchema.max(500),
  assetName: z.string().max(500).nullable(),
  checklistItems: z.array(z.object({
    id: UUIDSchema,
    description: NonEmptyStringSchema.max(5_000),
    isCompleted: z.boolean(),
    sortOrder: z.number().int().min(0).max(10_000),
  }).strict()).max(500),
  meteredPartId: UUIDSchema.nullable(),
  expectedVersion: VersionSchema.nullable(),
  // Offline card/meter facts. Optional so caches and servers from before these fields still parse.
  priority: MobileFieldPrioritySchema.optional(),
  dueDate: IsoTimestampSchema.nullable().optional(),
  meterReading: z.number().finite().nullable().optional(),
  meterUnit: z.enum(['HOURS']).nullable().optional(),
  updatedAt: IsoTimestampSchema,
  authzVersion: VersionSchema,
}).strict();

export const MobileContextualQrRequestSchema = z.object({
  protocolVersion: VersionSchema,
  schemaVersion: VersionSchema,
  facilityId: UUIDSchema,
  qrValue: NonEmptyStringSchema.max(2_048),
}).strict();

const MobileDeferCommandSchema = z.object({
  protocolVersion: VersionSchema,
  schemaVersion: VersionSchema,
  facilityId: UUIDSchema,
  command: z.literal('DEFER'),
  expectedVersion: VersionSchema,
  reasonCode: z.enum([
    'WAITING_PART',
    'WAITING_CUSTOMER_APPROVAL',
    'WAITING_EXTERNAL_SERVICE',
    'WAITING_CAPACITY',
    'WAITING_OTHER',
  ]),
  note: z.string().trim().max(1_000).optional(),
}).strict();

const MobileResumeCommandSchema = z.object({
  protocolVersion: VersionSchema,
  schemaVersion: VersionSchema,
  facilityId: UUIDSchema,
  command: z.literal('RESUME'),
  expectedVersion: VersionSchema,
}).strict();

const MobileApproveCommandSchema = z.object({
  protocolVersion: VersionSchema,
  schemaVersion: VersionSchema,
  facilityId: UUIDSchema,
  command: z.literal('APPROVE'),
  expectedVersion: VersionSchema,
  idempotencyKey: CanonicalIdempotencyKeySchema,
}).strict();

const MobileRequestCorrectionCommandSchema = z.object({
  protocolVersion: VersionSchema,
  schemaVersion: VersionSchema,
  facilityId: UUIDSchema,
  command: z.literal('REQUEST_CORRECTION'),
  expectedVersion: VersionSchema,
  idempotencyKey: CanonicalIdempotencyKeySchema,
  reviewComment: z.string().trim().min(1).max(1_000),
}).strict();

const MobileReviewCommandSchema = z.discriminatedUnion('command', [
  MobileApproveCommandSchema,
  MobileRequestCorrectionCommandSchema,
]);

export const MobileWorkOrderCommandSchema = z.union([
  MobileDeferCommandSchema,
  MobileResumeCommandSchema,
  MobileReviewCommandSchema,
]);

export const MobileDeepLinkTargetSchema = z.enum(['INBOX', 'WORK_ORDER', 'REQUEST', 'ASSET']);
export const MobileDeepLinkAuthorizationRequestSchema = z.object({
  protocolVersion: VersionSchema,
  schemaVersion: VersionSchema,
  facilityId: UUIDSchema,
  target: MobileDeepLinkTargetSchema,
  recordId: UUIDSchema.optional(),
}).strict().superRefine((value, context) => {
  if (value.target !== 'INBOX' && !value.recordId) {
    context.addIssue({
      code: 'custom',
      path: ['recordId'],
      message: 'The selected deep-link target requires a record ID',
    });
  }
  if (value.target === 'INBOX' && value.recordId !== undefined) {
    context.addIssue({
      code: 'custom',
      path: ['recordId'],
      message: 'Inbox deep links do not accept a record ID',
    });
  }
});

export const MobilePushEventTypeSchema = z.enum([
  'RECORD_CHANGED',
  'AUTHORIZATION_CHANGED',
  'DEVICE_REVOKED',
  'KILL_SWITCH_CHANGED',
]);

const MobilePushDeepLinkHintSchema = z.discriminatedUnion('target', [
  z.object({ target: z.literal('INBOX') }).strict(),
  z.object({ target: z.literal('WORK_ORDER'), recordId: UUIDSchema }).strict(),
  z.object({ target: z.literal('REQUEST'), recordId: UUIDSchema }).strict(),
  z.object({ target: z.literal('ASSET'), recordId: UUIDSchema }).strict(),
]);

/**
 * Deliberately opaque notification payload. There is nowhere in this schema
 * to place a person, facility, defect, cost, or maintenance description.
 */
export const MobilePushPayloadSchema = z.object({
  protocolVersion: VersionSchema,
  eventId: UUIDSchema,
  eventType: MobilePushEventTypeSchema,
  deepLinkHint: MobilePushDeepLinkHintSchema.optional(),
}).strict();

export const MobileRealtimeAuthRefreshSchema = z.object({
  accessToken: z.string().min(32).max(16_384).regex(/^\S+$/, 'Access token must not contain whitespace'),
}).strict();

export const MobileRealtimeRevocationCauseSchema = z.enum([
  'DEVICE_REVOKED',
  'AUTHORIZATION_CHANGED',
  'TOKEN_EXPIRED',
  'SESSION_REVOKED',
]);

export const MobileRealtimeRevocationEnvelopeSchema = z.object({
  cause: MobileRealtimeRevocationCauseSchema,
}).strict();

export const MobileRealtimeSubscriptionSchema = z.object({
  facilityId: UUIDSchema,
  topic: z.enum(['INBOX', 'WORK_ORDER']),
  recordId: UUIDSchema.optional(),
}).strict().superRefine((value, context) => {
  if (value.topic === 'WORK_ORDER' && !value.recordId) {
    context.addIssue({
      code: 'custom',
      path: ['recordId'],
      message: 'Work-order subscriptions require a record ID',
    });
  }
  if (value.topic === 'INBOX' && value.recordId !== undefined) {
    context.addIssue({
      code: 'custom',
      path: ['recordId'],
      message: 'Inbox subscriptions do not accept a record ID',
    });
  }
});

const NullableIsoTimestampSchema = IsoTimestampSchema.nullable();

export const MobileFieldRequestSchema = z.object({
  id: UUIDSchema,
  title: NonEmptyStringSchema.max(160),
  description: z.string().max(5_000).nullable(),
  priority: MobileFieldPrioritySchema,
  status: NonEmptyStringSchema.max(64),
  assetId: UUIDSchema.nullable(),
  assetName: z.string().max(500).nullable(),
  version: VersionSchema,
  createdAt: NullableIsoTimestampSchema,
  updatedAt: NullableIsoTimestampSchema,
}).strict();

export const MobileFieldRequestListResponseSchema = z.object({
  requests: z.array(MobileFieldRequestSchema).max(50),
}).strict();

const MobileAssetSummarySchema = z.object({
  id: UUIDSchema,
  name: NonEmptyStringSchema.max(500),
  partNumber: z.string().max(500).nullable(),
  criticality: z.string().max(64).nullable(),
  runningHoursEnabled: z.boolean(),
  currentRunningHours: z.number().finite(),
  version: VersionSchema,
  updatedAt: NullableIsoTimestampSchema,
  system: z.object({ id: UUIDSchema, name: NonEmptyStringSchema.max(500) }).strict(),
}).strict();

export const MobileAssetListResponseSchema = z.object({
  assets: z.array(MobileAssetSummarySchema).max(50),
}).strict();

export const MobileAssetDetailSchema = MobileAssetSummarySchema.extend({
  description: z.string().max(10_000).nullable(),
  lastMaintenanceDate: NullableIsoTimestampSchema,
  nextMaintenanceDate: NullableIsoTimestampSchema,
}).strict();

const MobileWorkOrderSummarySchema = z.object({
  id: UUIDSchema,
  workOrderNumber: z.string().max(160).nullable(),
  title: NonEmptyStringSchema.max(500),
  description: z.string().max(10_000).nullable(),
  type: NonEmptyStringSchema.max(64),
  priority: MobileFieldPrioritySchema,
  status: NonEmptyStringSchema.max(64),
  version: VersionSchema,
  dueDate: NullableIsoTimestampSchema,
  updatedAt: NullableIsoTimestampSchema,
  waitReasonCode: z.string().max(128).nullable(),
  waitReasonNote: z.string().max(1_000).nullable(),
  waitingSince: NullableIsoTimestampSchema,
  facility: z.object({ id: UUIDSchema, name: NonEmptyStringSchema.max(500) }).strict().nullable(),
  asset: z.object({
    id: UUIDSchema,
    name: NonEmptyStringSchema.max(500),
    partNumber: z.string().max(500).nullable(),
    metered: z.boolean(),
    meterReading: z.number().finite().nullable(),
    expectedVersion: VersionSchema.nullable(),
  }).strict().nullable(),
  checklistItems: z.array(z.object({
    id: UUIDSchema,
    description: NonEmptyStringSchema.max(5_000),
    isCompleted: z.boolean(),
    sortOrder: z.number().int().min(0).max(10_000),
  }).strict()).max(500),
  comments: z.array(z.object({
    id: UUIDSchema,
    content: NonEmptyStringSchema.max(10_000),
    authorName: z.string().max(500).nullable(),
    createdAt: NullableIsoTimestampSchema,
  }).strict()).max(50),
  approval: z.object({
    recordId: UUIDSchema,
    status: NonEmptyStringSchema.max(64),
    reviewComment: z.string().max(1_000).nullable(),
  }).strict().nullable(),
  assignee: z.object({ id: UUIDSchema, name: z.string().max(500).nullable() }).strict().nullable().optional(),
  costs: z.object({
    labor: z.number().finite(), parts: z.number().finite(), other: z.number().finite(), total: z.number().finite(),
  }).strict().optional(),
}).strict();

export const MobileWorkOrderDetailResponseSchema = z.object({
  workOrder: MobileWorkOrderSummarySchema,
  timer: z.object({ id: UUIDSchema, startedAt: NullableIsoTimestampSchema }).strict().nullable(),
  inventoryItems: z.array(z.object({
    id: UUIDSchema,
    name: NonEmptyStringSchema.max(500),
    partNumber: z.string().max(500).nullable(),
    unit: NonEmptyStringSchema.max(64),
    currentStock: NonEmptyStringSchema.max(128),
    version: VersionSchema,
  }).strict()).max(200),
}).strict();

export const MobileInboxItemSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.enum(['OWN_REQUEST', 'WORK_ORDER']),
    recordId: UUIDSchema,
    title: NonEmptyStringSchema.max(500),
    state: NonEmptyStringSchema.max(64),
    priority: MobileFieldPrioritySchema,
    updatedAt: NullableIsoTimestampSchema,
    // Linked maintenance-record review state; optional so cached inboxes from before this field still parse.
    approvalStatus: z.string().max(64).nullable().optional(),
    // Omitted for requesters, who may not see technician assignments.
    assigneeName: z.string().max(500).nullable().optional(),
    allowedActions: z.array(z.literal('OPEN')).max(1),
  }).strict(),
  z.object({
    kind: z.literal('SYNC_ATTENTION'),
    recordId: UUIDSchema,
    entityType: NonEmptyStringSchema.max(128),
    entityId: UUIDSchema,
    state: z.enum(['RETRYABLE', 'CONFLICT', 'REJECTED', 'QUARANTINED']),
    baseVersion: BaseVersionSchema,
    errorCode: z.string().max(256).nullable(),
    retryAt: NullableIsoTimestampSchema,
    updatedAt: NullableIsoTimestampSchema,
    allowedActions: z.array(z.enum(['RETRY', 'DEFER', 'CORRECT', 'OMIT'])).max(2),
  }).strict(),
]);

export const MobileInboxResponseSchema = z.object({
  items: z.array(MobileInboxItemSchema).max(50),
}).strict();

export const MobileSyncRecoveryCommandResponseSchema = z.object({
  operationId: UUIDSchema,
  action: MobileSyncRecoveryActionSchema,
  outcome: z.enum(['REQUEUED', 'DEFERRED', 'CORRECTION_REQUIRED', 'OMITTED']),
  state: z.enum(['ACCEPTED', 'RETRYABLE', 'CONFLICT', 'REJECTED', 'QUARANTINED']),
  baseVersion: BaseVersionSchema,
  availableAt: IsoTimestampSchema,
  processedAt: IsoTimestampSchema,
  terminal: z.boolean(),
  replayed: z.boolean(),
}).strict();

export const MobileOperationalProjectionSchema = z.object({
  facilityId: UUIDSchema,
  workByStatus: legacyRecord(NonEmptyStringSchema.max(64), integralNumber().min(0)),
  pendingApprovals: integralNumber().min(0),
  syncAttention: integralNumber().min(0),
  outOfStockItems: integralNumber().min(0),
  generatedAt: IsoTimestampSchema,
}).strict();

export const MobileQrAuthorizationResponseSchema = z.object({
  target: z.enum(['FACILITY', 'SYSTEM', 'ASSET']),
  recordId: UUIDSchema,
  displayName: NonEmptyStringSchema.max(500),
  authorized: z.literal(true),
}).strict();

export const MobileDeepLinkAuthorizationResponseSchema = z.object({
  authorized: z.literal(true),
  path: z.string().regex(/^\/(?:inbox|work|requests|assets)(?:[/?][^#]*)?$/).max(2_048),
}).strict();

export const MobilePushRegistrationResponseSchema = z.object({
  deviceId: UUIDSchema,
  platform: z.enum(MobilePushPlatform),
  status: z.literal('REGISTERED'),
}).strict();

export const MobileDeletionRequestStatusValueSchema = z.enum([
  'PSEUDONYMIZATION_PENDING',
  'PROCESSING',
  'COMPLETED',
  'REJECTED',
]);

const MobileDeletionRequestStatusObjectSchema = z.object({
  deletionRequestId: UUIDSchema,
  status: MobileDeletionRequestStatusValueSchema,
  requestedAt: IsoTimestampSchema,
  pseudonymizationComplete: z.boolean(),
  legalAuditReferencesPreserved: z.literal(true),
}).strict();

function addDeletionCompletionTruthIssue(
  value: { status: z.infer<typeof MobileDeletionRequestStatusValueSchema>; pseudonymizationComplete: boolean },
  context: z.RefinementCtx,
): void {
  if (value.pseudonymizationComplete !== (value.status === 'COMPLETED')) {
    context.addIssue({
      code: 'custom',
      path: ['pseudonymizationComplete'],
      message: 'Deletion completion flag does not match the authoritative status',
    });
  }
}

export const MobileDeletionRequestStatusSchema = MobileDeletionRequestStatusObjectSchema
  .superRefine(addDeletionCompletionTruthIssue);

export const MobileDeletionRequestCreateResponseSchema = MobileDeletionRequestStatusObjectSchema.extend({
  replayed: z.boolean(),
  privacyStatusToken: NonEmptyStringSchema.max(16_384),
  tokenType: z.literal('Bearer'),
  expiresInSeconds: integralNumber().positive(),
  access: z.literal('PRIVACY_STATUS_ONLY'),
}).strict().superRefine(addDeletionCompletionTruthIssue);

export const MobileDeletionRequestCurrentResponseSchema = z.object({
  deletionRequest: MobileDeletionRequestStatusSchema.nullable(),
}).strict();

export const MobileWorkOrderCommandResponseSchema = z.union([
  z.object({ workOrder: MobileWorkOrderSummarySchema }).strict(),
  z.object({ review: z.object({
    workOrderId: UUIDSchema,
    recordId: UUIDSchema,
    command: z.enum(['APPROVE', 'REQUEST_CORRECTION']),
    status: z.enum(['APPROVED', 'REJECTED']),
    expectedVersion: VersionSchema,
    reviewedAt: IsoTimestampSchema,
  }).strict(), replayed: z.boolean() }).strict().superRefine((response, context) => {
    const matches = (response.review.command === 'APPROVE' && response.review.status === 'APPROVED')
      || (response.review.command === 'REQUEST_CORRECTION' && response.review.status === 'REJECTED');
    if (!matches) {
      context.addIssue({
        code: 'custom',
        path: ['review', 'status'],
        message: 'Review command and status do not match',
      });
    }
  }),
]);



export type MobilePrincipalSnapshot = z.infer<typeof MobilePrincipalSnapshotSchema>;
export type FacilityCapabilityManifest = z.infer<typeof FacilityCapabilityManifestSchema>;
export type MobileWorkspaceResponse = z.infer<typeof MobileWorkspaceResponseSchema>;
export type MobileChallengeResponse = z.infer<typeof MobileChallengeResponseSchema>;
export type MobileTokenResponse = z.infer<typeof MobileTokenResponseSchema>;
export type MobileLoginResponse = z.infer<typeof MobileLoginResponseSchema>;
export type MobilePrivacyLoginResponse = z.infer<typeof MobilePrivacyLoginResponseSchema>;
export type MobileLoginV2Response = z.infer<typeof MobileLoginV2ResponseSchema>;
export type MobileRefreshResponse = z.infer<typeof MobileRefreshResponseSchema>;
export type MobileRefreshV2Response = z.infer<typeof MobileRefreshV2ResponseSchema>;
export type MobileDeviceRegistrationResponse = z.infer<typeof MobileDeviceRegistrationResponseSchema>;
export type MobileDeviceRevocationResponse = z.infer<typeof MobileDeviceRevocationResponseSchema>;
export type MobileCurrentPrincipalDevice = z.infer<typeof MobileCurrentPrincipalDeviceSchema>;
export type MobileDeviceListResponse = z.infer<typeof MobileDeviceListResponseSchema>;
export type OfflineAuthorizationLease = z.infer<typeof OfflineAuthorizationLeaseSchema>;
export type MobileFacilityEntry = z.infer<typeof MobileFacilityEntrySchema>;
export type MobileMeResponse = z.infer<typeof MobileMeResponseSchema>;
export type MobileMeV2Response = z.infer<typeof MobileMeV2ResponseSchema>;
export type MobileLeaseResponse = z.infer<typeof MobileLeaseResponseSchema>;
export type MobileLeaseV2Response = z.infer<typeof MobileLeaseV2ResponseSchema>;
export type MobileBootstrapResponse = z.infer<typeof MobileBootstrapResponseSchema>;
export type MobileBootstrapV2Response = z.infer<typeof MobileBootstrapV2ResponseSchema>;
export type MobileOperationEnvelope = z.infer<typeof MobileOperationEnvelopeSchema>;
export type MobileSyncBatchRequest = z.infer<typeof MobileSyncBatchRequestSchema>;
export type MobileSyncBatchStatusRequest = z.infer<typeof MobileSyncBatchStatusRequestSchema>;
export type MobileSyncChangesRequest = z.infer<typeof MobileSyncChangesRequestSchema>;
export type MobileOperationResult = z.infer<typeof MobileOperationResultSchema>;
export type MobileSyncBatchReceiptResponse = z.infer<typeof MobileSyncBatchReceiptResponseSchema>;
export type MobileChangeEvent = z.infer<typeof MobileChangeEventSchema>;
export type MobileChangePage = z.infer<typeof MobileChangePageSchema>;
export type MobileEvidenceKindValue = z.infer<typeof MobileEvidenceKindSchema>;
export type MobileAttachmentInitRequest = z.infer<typeof MobileAttachmentInitRequestSchema>;
export type MobileAttachmentCompleteRequest = z.infer<typeof MobileAttachmentCompleteRequestSchema>;
export type MobileAttachmentDescriptor = z.infer<typeof MobileAttachmentDescriptorSchema>;
export type MobileMultipartIntent = z.infer<typeof MobileMultipartIntentSchema>;
export type MobileAttachmentInitResponse = z.infer<typeof MobileAttachmentInitResponseSchema>;
export type MobileAttachmentScannerStatus = z.infer<typeof MobileAttachmentScannerStatusSchema>;
export type MobileAttachmentResponseState = z.infer<typeof MobileAttachmentResponseStateSchema>;
export type MobileAttachmentCompleteResponse = z.infer<typeof MobileAttachmentCompleteResponseSchema>;
export type MobileDeletionRequestCreate = z.infer<typeof MobileDeletionRequestCreateSchema>;
export type MobileDeletionRequestQuery = z.infer<typeof MobileDeletionRequestQuerySchema>;
export type MobilePushRegistration = z.infer<typeof MobilePushRegistrationSchema>;
export type MobileFieldRequestCreate = z.infer<typeof MobileFieldRequestCreateSchema>;
export type MobileFieldListQuery = z.infer<typeof MobileFieldListQuerySchema>;
export type MobileAssetSearchQuery = z.infer<typeof MobileAssetSearchQuerySchema>;
export type MobileInboxQuery = z.infer<typeof MobileInboxQuerySchema>;
export type MobileSyncRecoveryAction = z.infer<typeof MobileSyncRecoveryActionSchema>;
export type MobileSyncRecoveryCommand = z.infer<typeof MobileSyncRecoveryCommandSchema>;
export type MobileMyWorkQuery = z.infer<typeof MobileMyWorkQuerySchema>;
export type MobileMyWorkSnapshotPayload = z.infer<typeof MobileMyWorkSnapshotPayloadSchema>;
export type MobileContextualQrRequest = z.infer<typeof MobileContextualQrRequestSchema>;
export type MobileWorkOrderCommand = z.infer<typeof MobileWorkOrderCommandSchema>;
export type MobileDeepLinkAuthorizationRequest = z.infer<typeof MobileDeepLinkAuthorizationRequestSchema>;
export type MobilePushPayload = z.infer<typeof MobilePushPayloadSchema>;
export type MobileRealtimeAuthRefresh = z.infer<typeof MobileRealtimeAuthRefreshSchema>;
export type MobileRealtimeRevocationCause = z.infer<typeof MobileRealtimeRevocationCauseSchema>;
export type MobileRealtimeRevocationEnvelope = z.infer<typeof MobileRealtimeRevocationEnvelopeSchema>;
export type MobileRealtimeSubscription = z.infer<typeof MobileRealtimeSubscriptionSchema>;
export type MobileFieldRequest = z.infer<typeof MobileFieldRequestSchema>;
export type MobileFieldRequestListResponse = z.infer<typeof MobileFieldRequestListResponseSchema>;
export type MobileAssetSummary = z.infer<typeof MobileAssetSummarySchema>;
export type MobileAssetDetail = z.infer<typeof MobileAssetDetailSchema>;
export type MobileWorkOrderDetailResponse = z.infer<typeof MobileWorkOrderDetailResponseSchema>;
export type MobileInboxItem = z.infer<typeof MobileInboxItemSchema>;
export type MobileInboxResponse = z.infer<typeof MobileInboxResponseSchema>;
export type MobileSyncRecoveryCommandResponse = z.infer<typeof MobileSyncRecoveryCommandResponseSchema>;
export type MobileOperationalProjection = z.infer<typeof MobileOperationalProjectionSchema>;
export type MobileQrAuthorizationResponse = z.infer<typeof MobileQrAuthorizationResponseSchema>;
export type MobileDeepLinkAuthorizationResponse = z.infer<typeof MobileDeepLinkAuthorizationResponseSchema>;
export type MobilePushRegistrationResponse = z.infer<typeof MobilePushRegistrationResponseSchema>;
export type MobileDeletionRequestStatus = z.infer<typeof MobileDeletionRequestStatusSchema>;
export type MobileDeletionRequestStatusValue = z.infer<typeof MobileDeletionRequestStatusValueSchema>;
export type MobileDeletionRequestCreateResponse = z.infer<typeof MobileDeletionRequestCreateResponseSchema>;
export type MobileDeletionRequestCurrentResponse = z.infer<typeof MobileDeletionRequestCurrentResponseSchema>;
export type MobileWorkOrderCommandResponse = z.infer<typeof MobileWorkOrderCommandResponseSchema>;

export type CanonicalApiError = z.infer<typeof CanonicalApiErrorSchema>;
