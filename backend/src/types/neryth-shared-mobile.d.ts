/**
 * The backend still compiles with TypeScript's legacy Node resolver while the
 * shared runtime package uses modern conditional exports. Keep this bridge as
 * types-only metadata; runtime code still resolves the reproducible
 * `@neryth/shared/mobile` file dependency and consumes its actual Zod schemas.
 */
declare module '@neryth/shared/mobile' {
    export const canonicalMobileJson:
        typeof import('../../../shared/dist/types/mobile/signing').canonicalMobileJson;
    export const mobileOperationSigningBytes:
        typeof import('../../../shared/dist/types/mobile/signing').mobileOperationSigningBytes;
    export const mobileOperationSigningText:
        typeof import('../../../shared/dist/types/mobile/signing').mobileOperationSigningText;
    export type CanonicalJsonValue =
        import('../../../shared/dist/types/mobile/signing').CanonicalJsonValue;
    export const FacilityCapabilityManifestSchema:
        typeof import('../../../shared/dist/types/mobile/index').FacilityCapabilityManifestSchema;
    export const MobilePrincipalSnapshotSchema:
        typeof import('../../../shared/dist/types/mobile/index').MobilePrincipalSnapshotSchema;
    export const OfflineAuthorizationLeaseSchema:
        typeof import('../../../shared/dist/types/mobile/index').OfflineAuthorizationLeaseSchema;
    export const MobilePushRegistrationSchema:
        typeof import('../../../shared/dist/types/mobile/index').MobilePushRegistrationSchema;
    export const MobileSyncBatchRequestSchema:
        typeof import('../../../shared/dist/types/mobile/index').MobileSyncBatchRequestSchema;
    export const MobileSyncBatchStatusRequestSchema:
        typeof import('../../../shared/dist/types/mobile/index').MobileSyncBatchStatusRequestSchema;
    export const MobileSyncChangesRequestSchema:
        typeof import('../../../shared/dist/types/mobile/index').MobileSyncChangesRequestSchema;
    export const MobileAttachmentInitRequestSchema:
        typeof import('../../../shared/dist/types/mobile/index').MobileAttachmentInitRequestSchema;
    export const MobileAttachmentCompleteRequestSchema:
        typeof import('../../../shared/dist/types/mobile/index').MobileAttachmentCompleteRequestSchema;
    export const MobileDeletionRequestCreateSchema:
        typeof import('../../../shared/dist/types/mobile/index').MobileDeletionRequestCreateSchema;
    export const MobileDeletionRequestQuerySchema:
        typeof import('../../../shared/dist/types/mobile/index').MobileDeletionRequestQuerySchema;
    export type MobileSyncBatchRequest =
        import('../../../shared/dist/types/mobile/index').MobileSyncBatchRequest;
    export type MobileOperationEnvelope =
        import('../../../shared/dist/types/mobile/index').MobileOperationEnvelope;
    export type MobileAttachmentInitRequest =
        import('../../../shared/dist/types/mobile/index').MobileAttachmentInitRequest;
    export type MobileAttachmentCompleteRequest =
        import('../../../shared/dist/types/mobile/index').MobileAttachmentCompleteRequest;
}
