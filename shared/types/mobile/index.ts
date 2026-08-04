import { z } from 'zod';

export const MOBILE_MAX_BATCH_OPERATIONS = 50;
export const MOBILE_MAX_PAYLOAD_BYTES = 1_048_576;

const UUIDSchema = z.string().uuid();
const SHA256Schema = z.string().regex(/^[a-f0-9]{64}$/, 'Expected a lowercase SHA-256 hash');
const NonEmptyStringSchema = z.string().trim().min(1);
const VersionSchema = z.number().int().min(1).max(2_147_483_647);

const ISO_TIMESTAMP_PATTERN = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;

/**
 * The wire format is an RFC 3339 timestamp with seconds and an explicit UTC
 * offset. Date-only, locale-specific, and space-separated client timestamps
 * are intentionally rejected to keep ordering and signatures deterministic.
 */
export const IsoTimestampSchema = z.string().superRefine((value, context) => {
  const match = ISO_TIMESTAMP_PATTERN.exec(value);
  if (!match || Number.isNaN(Date.parse(value))) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: 'Expected a parseable RFC 3339 timestamp' });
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
    context.addIssue({ code: z.ZodIssueCode.custom, message: 'Expected a valid RFC 3339 timestamp' });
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
  z.record(JsonValueSchema),
]));

const JsonObjectSchema = z.record(JsonValueSchema);

function utf8ByteLength(value: JsonValue): number {
  return new TextEncoder().encode(JSON.stringify(value)).byteLength;
}

function addPayloadSizeIssue(value: JsonValue, context: z.RefinementCtx, label: string): void {
  if (utf8ByteLength(value) > MOBILE_MAX_PAYLOAD_BYTES) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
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
  email: z.string().email(),
  displayName: NonEmptyStringSchema.max(256),
  role: MobileRoleSchema,
  assignedFacilityIds: z.array(UUIDSchema).min(1).superRefine((facilityIds, context) => {
    if (new Set(facilityIds).size !== facilityIds.length) {
      context.addIssue({ code: z.ZodIssueCode.custom, message: 'Assigned facilities must be unique' });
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
  capabilities: z.record(NonEmptyStringSchema.max(128), z.boolean()),
  terminology: z.record(NonEmptyStringSchema.max(128), NonEmptyStringSchema.max(256)),
  authzVersion: VersionSchema,
  issuedAt: IsoTimestampSchema,
}).strict();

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
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['expiresAt'], message: 'Lease expiry must be after issuance' });
  }
  if (new Set(lease.allowedOperationTypes).size !== lease.allowedOperationTypes.length) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['allowedOperationTypes'], message: 'Allowed operation types must be unique' });
  }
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

export const MobileOperationStateSchema = z.nativeEnum(MobileOperationState);

export const MobileOperationEnvelopeSchema = z.object({
  protocolVersion: VersionSchema,
  schemaVersion: VersionSchema,
  opId: UUIDSchema,
  idempotencyKey: NonEmptyStringSchema.max(256),
  companyId: UUIDSchema,
  principalId: UUIDSchema,
  facilityId: UUIDSchema,
  deviceId: UUIDSchema,
  leaseId: UUIDSchema,
  authzVersion: VersionSchema,
  operationType: NonEmptyStringSchema.max(128),
  entityType: NonEmptyStringSchema.max(128),
  entityId: UUIDSchema,
  state: MobileOperationStateSchema,
  dependsOn: z.array(UUIDSchema).max(MOBILE_MAX_BATCH_OPERATIONS),
  payload: JsonObjectSchema,
  payloadHash: SHA256Schema,
  clientTimestamp: IsoTimestampSchema,
}).strict().superRefine((operation, context) => {
  if (operation.dependsOn.includes(operation.opId)) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['dependsOn'], message: 'An operation cannot depend on itself' });
  }
  if (new Set(operation.dependsOn).size !== operation.dependsOn.length) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['dependsOn'], message: 'Operation dependencies must be unique' });
  }
  addPayloadSizeIssue(operation.payload, context, 'Operation payload');
});

function hasDependencyCycle(operations: ReadonlyArray<MobileOperationEnvelope>): boolean {
  const dependenciesByOperation = new Map(operations.map((operation) => [operation.opId, operation.dependsOn]));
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
  clientTimestamp: IsoTimestampSchema,
  operations: z.array(MobileOperationEnvelopeSchema).min(1).max(MOBILE_MAX_BATCH_OPERATIONS),
}).strict().superRefine((batch, context) => {
  const operationIds = new Set(batch.operations.map((operation) => operation.opId));
  if (operationIds.size !== batch.operations.length) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['operations'], message: 'Operation IDs must be unique within a batch' });
  }

  for (const [index, operation] of batch.operations.entries()) {
    for (const dependency of operation.dependsOn) {
      if (!operationIds.has(dependency)) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['operations', index, 'dependsOn'],
          message: 'Operation dependencies must reference operations in the same batch',
        });
      }
    }
  }

  if (hasDependencyCycle(batch.operations)) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['operations'], message: 'Operation dependencies must not contain a cycle' });
  }

  if (aggregatePayloadUtf8ByteLength(batch.operations.map((operation) => operation.payload)) > MOBILE_MAX_PAYLOAD_BYTES) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['operations'],
      message: `Batch payloads must not exceed ${MOBILE_MAX_PAYLOAD_BYTES} UTF-8 bytes`,
    });
  }
});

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

export const MobileChangeEventSchema = z.object({
  sequence: z.number().int().min(1),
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
  cursor: NonEmptyStringSchema.max(4_096).nullable(),
  nextCursor: NonEmptyStringSchema.max(4_096).nullable(),
  changes: z.array(MobileChangeEventSchema),
}).strict();

export enum MobileAttachmentState {
  STAGED = 'STAGED',
  UPLOADING = 'UPLOADING',
  UPLOADED = 'UPLOADED',
  SCANNING = 'SCANNING',
  AVAILABLE = 'AVAILABLE',
  REJECTED = 'REJECTED',
}

export const MobileAttachmentDescriptorSchema = z.object({
  protocolVersion: VersionSchema,
  schemaVersion: VersionSchema,
  attachmentId: UUIDSchema,
  companyId: UUIDSchema,
  facilityId: UUIDSchema,
  entityType: NonEmptyStringSchema.max(128),
  entityId: UUIDSchema,
  fileName: NonEmptyStringSchema.max(255),
  mimeType: z.string().regex(/^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/i, 'Expected a MIME type'),
  byteSize: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
  sha256: SHA256Schema,
  state: z.nativeEnum(MobileAttachmentState),
  createdAt: IsoTimestampSchema,
}).strict();

export enum MobilePushPlatform {
  APNS = 'APNS',
  FCM = 'FCM',
}

export const MobilePushRegistrationSchema = z.object({
  protocolVersion: VersionSchema,
  schemaVersion: VersionSchema,
  deviceId: UUIDSchema,
  platform: z.nativeEnum(MobilePushPlatform),
  token: NonEmptyStringSchema.max(4_096),
  registeredAt: IsoTimestampSchema,
}).strict();

export type MobilePrincipalSnapshot = z.infer<typeof MobilePrincipalSnapshotSchema>;
export type FacilityCapabilityManifest = z.infer<typeof FacilityCapabilityManifestSchema>;
export type OfflineAuthorizationLease = z.infer<typeof OfflineAuthorizationLeaseSchema>;
export type MobileOperationEnvelope = z.infer<typeof MobileOperationEnvelopeSchema>;
export type MobileSyncBatchRequest = z.infer<typeof MobileSyncBatchRequestSchema>;
export type MobileOperationResult = z.infer<typeof MobileOperationResultSchema>;
export type MobileChangePage = z.infer<typeof MobileChangePageSchema>;
export type MobileAttachmentDescriptor = z.infer<typeof MobileAttachmentDescriptorSchema>;
export type MobilePushRegistration = z.infer<typeof MobilePushRegistrationSchema>;
export type CanonicalApiError = z.infer<typeof CanonicalApiErrorSchema>;
