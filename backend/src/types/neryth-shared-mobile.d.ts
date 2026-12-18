/**
 * The backend still compiles with TypeScript's legacy Node resolver while the
 * shared runtime package uses modern conditional exports. Keep this bridge as
 * types-only metadata; runtime code still resolves the reproducible
 * `@neryth/shared/mobile` file dependency and consumes its actual Zod schemas.
 */
declare module '@neryth/shared/mobile' {
    export const MOBILE_CURRENT_PROTOCOL_VERSION:
        typeof import('../../../shared/dist/types/mobile/index').MOBILE_CURRENT_PROTOCOL_VERSION;
    export const MOBILE_CURRENT_CONTRACT_VERSION:
        typeof import('../../../shared/dist/types/mobile/index').MOBILE_CURRENT_CONTRACT_VERSION;
    export const MOBILE_MINIMUM_CONTRACT_VERSION:
        typeof import('../../../shared/dist/types/mobile/index').MOBILE_MINIMUM_CONTRACT_VERSION;
    export const MOBILE_MINIMUM_PROTOCOL_VERSION:
        typeof import('../../../shared/dist/types/mobile/index').MOBILE_MINIMUM_PROTOCOL_VERSION;
    export const MOBILE_SCHEMA_VERSION:
        typeof import('../../../shared/dist/types/mobile/index').MOBILE_SCHEMA_VERSION;
    export const canonicalMobileJson:
        typeof import('../../../shared/dist/types/mobile/signing').canonicalMobileJson;
    export const mobileOperationSigningBytes:
        typeof import('../../../shared/dist/types/mobile/signing').mobileOperationSigningBytes;
    export const mobileOperationSigningText:
        typeof import('../../../shared/dist/types/mobile/signing').mobileOperationSigningText;
    export const mobileExpectedEntityType:
        typeof import('../../../shared/dist/types/mobile/index').mobileExpectedEntityType;
    export type CanonicalJsonValue =
        import('../../../shared/dist/types/mobile/signing').CanonicalJsonValue;
    export const FacilityCapabilityManifestSchema:
        typeof import('../../../shared/dist/types/mobile/index').FacilityCapabilityManifestSchema;
    export const MobilePrincipalSnapshotSchema:
        typeof import('../../../shared/dist/types/mobile/index').MobilePrincipalSnapshotSchema;
    export const MobileAccountAccessStateSchema:
        typeof import('../../../shared/dist/types/mobile/index').MobileAccountAccessStateSchema;
    export const MobileAccountAccessModeSchema:
        typeof import('../../../shared/dist/types/mobile/index').MobileAccountAccessModeSchema;
    export const MobileAccountAccessRevisionSchema:
        typeof import('../../../shared/dist/types/mobile/index').MobileAccountAccessRevisionSchema;
    export const MobileAccountAccessDatesSchema:
        typeof import('../../../shared/dist/types/mobile/index').MobileAccountAccessDatesSchema;
    export const MobileAccountAccessSchema:
        typeof import('../../../shared/dist/types/mobile/index').MobileAccountAccessSchema;
    export const MobileLoginResponseSchema:
        typeof import('../../../shared/dist/types/mobile/index').MobileLoginResponseSchema;
    export const MobilePrivacyLoginResponseSchema:
        typeof import('../../../shared/dist/types/mobile/index').MobilePrivacyLoginResponseSchema;
    export const MobileLoginV2ResponseSchema:
        typeof import('../../../shared/dist/types/mobile/index').MobileLoginV2ResponseSchema;
    export const MobileRefreshResponseSchema:
        typeof import('../../../shared/dist/types/mobile/index').MobileRefreshResponseSchema;
    export const MobileRefreshV2ResponseSchema:
        typeof import('../../../shared/dist/types/mobile/index').MobileRefreshV2ResponseSchema;
    export const MobileDeviceListResponseSchema:
        typeof import('../../../shared/dist/types/mobile/index').MobileDeviceListResponseSchema;
    export const MobileDeviceRevocationResponseSchema:
        typeof import('../../../shared/dist/types/mobile/index').MobileDeviceRevocationResponseSchema;
    export const MobileMeResponseSchema:
        typeof import('../../../shared/dist/types/mobile/index').MobileMeResponseSchema;
    export const MobileMeV2ResponseSchema:
        typeof import('../../../shared/dist/types/mobile/index').MobileMeV2ResponseSchema;
    export const MobileLeaseResponseSchema:
        typeof import('../../../shared/dist/types/mobile/index').MobileLeaseResponseSchema;
    export const MobileLeaseV2ResponseSchema:
        typeof import('../../../shared/dist/types/mobile/index').MobileLeaseV2ResponseSchema;
    export const MobileBootstrapResponseSchema:
        typeof import('../../../shared/dist/types/mobile/index').MobileBootstrapResponseSchema;
    export const MobileBootstrapV2ResponseSchema:
        typeof import('../../../shared/dist/types/mobile/index').MobileBootstrapV2ResponseSchema;
    export const MobileAccountSupportSchema:
        typeof import('../../../shared/dist/types/mobile/index').MobileAccountSupportSchema;
    export const OfflineAuthorizationLeaseSchema:
        typeof import('../../../shared/dist/types/mobile/index').OfflineAuthorizationLeaseSchema;
    export const MobilePushRegistrationSchema:
        typeof import('../../../shared/dist/types/mobile/index').MobilePushRegistrationSchema;
    export const MobilePushPlatform:
        typeof import('../../../shared/dist/types/mobile/index').MobilePushPlatform;
    export const MobileSyncBatchRequestSchema:
        typeof import('../../../shared/dist/types/mobile/index').MobileSyncBatchRequestSchema;
    export const MobileSyncBatchStatusRequestSchema:
        typeof import('../../../shared/dist/types/mobile/index').MobileSyncBatchStatusRequestSchema;
    export const MobileSyncChangesRequestSchema:
        typeof import('../../../shared/dist/types/mobile/index').MobileSyncChangesRequestSchema;
    export const MobileAttachmentInitRequestSchema:
        typeof import('../../../shared/dist/types/mobile/index').MobileAttachmentInitRequestSchema;
    export const MobileEvidenceKind:
        typeof import('../../../shared/dist/types/mobile/index').MobileEvidenceKind;
    export const MobileEvidenceKindSchema:
        typeof import('../../../shared/dist/types/mobile/index').MobileEvidenceKindSchema;
    export const MobileAttachmentDescriptorSchema:
        typeof import('../../../shared/dist/types/mobile/index').MobileAttachmentDescriptorSchema;
    export const MobileAttachmentInitResponseSchema:
        typeof import('../../../shared/dist/types/mobile/index').MobileAttachmentInitResponseSchema;
    export const MobileAttachmentCompleteRequestSchema:
        typeof import('../../../shared/dist/types/mobile/index').MobileAttachmentCompleteRequestSchema;
    export const MobileDeletionRequestCreateSchema:
        typeof import('../../../shared/dist/types/mobile/index').MobileDeletionRequestCreateSchema;
    export const MobileDeletionRequestCreateResponseSchema:
        typeof import('../../../shared/dist/types/mobile/index').MobileDeletionRequestCreateResponseSchema;
    export const MobileDeletionRequestCurrentResponseSchema:
        typeof import('../../../shared/dist/types/mobile/index').MobileDeletionRequestCurrentResponseSchema;
    export const MobileDeletionRequestQuerySchema:
        typeof import('../../../shared/dist/types/mobile/index').MobileDeletionRequestQuerySchema;
    export const MobileFieldRequestCreateSchema:
        typeof import('../../../shared/dist/types/mobile/index').MobileFieldRequestCreateSchema;
    export const MobileFieldListQuerySchema:
        typeof import('../../../shared/dist/types/mobile/index').MobileFieldListQuerySchema;
    export const MobileAssetSearchQuerySchema:
        typeof import('../../../shared/dist/types/mobile/index').MobileAssetSearchQuerySchema;
    export const MobileInboxQuerySchema:
        typeof import('../../../shared/dist/types/mobile/index').MobileInboxQuerySchema;
    export const MobileSyncRecoveryCommandSchema:
        typeof import('../../../shared/dist/types/mobile/index').MobileSyncRecoveryCommandSchema;
    export const MobileSyncRecoveryCommandResponseSchema:
        typeof import('../../../shared/dist/types/mobile/index').MobileSyncRecoveryCommandResponseSchema;
    export const MobileMyWorkQuerySchema:
        typeof import('../../../shared/dist/types/mobile/index').MobileMyWorkQuerySchema;
    export const MobileMyWorkSnapshotPayloadSchema:
        typeof import('../../../shared/dist/types/mobile/index').MobileMyWorkSnapshotPayloadSchema;
    export const MobileContextualQrRequestSchema:
        typeof import('../../../shared/dist/types/mobile/index').MobileContextualQrRequestSchema;
    export const MobileWorkOrderCommandSchema:
        typeof import('../../../shared/dist/types/mobile/index').MobileWorkOrderCommandSchema;
    export const MobileWorkOrderCommandResponseSchema:
        typeof import('../../../shared/dist/types/mobile/index').MobileWorkOrderCommandResponseSchema;
    export const MobileWorkOrderDetailResponseSchema:
        typeof import('../../../shared/dist/types/mobile/index').MobileWorkOrderDetailResponseSchema;
    export const MobileDeepLinkAuthorizationRequestSchema:
        typeof import('../../../shared/dist/types/mobile/index').MobileDeepLinkAuthorizationRequestSchema;
    export const MobilePushPayloadSchema:
        typeof import('../../../shared/dist/types/mobile/index').MobilePushPayloadSchema;
    export const MobileRealtimeAuthRefreshSchema:
        typeof import('../../../shared/dist/types/mobile/index').MobileRealtimeAuthRefreshSchema;
    export const MobileRealtimeRevocationEnvelopeSchema:
        typeof import('../../../shared/dist/types/mobile/index').MobileRealtimeRevocationEnvelopeSchema;
    export const MobileRealtimeSubscriptionSchema:
        typeof import('../../../shared/dist/types/mobile/index').MobileRealtimeSubscriptionSchema;
    export type MobileSyncBatchRequest =
        import('../../../shared/dist/types/mobile/index').MobileSyncBatchRequest;
    export type MobileAccountAccess =
        import('../../../shared/dist/types/mobile/index').MobileAccountAccess;
    export type MobileLoginResponse =
        import('../../../shared/dist/types/mobile/index').MobileLoginResponse;
    export type MobilePrivacyLoginResponse =
        import('../../../shared/dist/types/mobile/index').MobilePrivacyLoginResponse;
    export type MobileLoginV2Response =
        import('../../../shared/dist/types/mobile/index').MobileLoginV2Response;
    export type MobileRefreshV2Response =
        import('../../../shared/dist/types/mobile/index').MobileRefreshV2Response;
    export type MobileMeV2Response =
        import('../../../shared/dist/types/mobile/index').MobileMeV2Response;
    export type MobileLeaseV2Response =
        import('../../../shared/dist/types/mobile/index').MobileLeaseV2Response;
    export type MobileBootstrapV2Response =
        import('../../../shared/dist/types/mobile/index').MobileBootstrapV2Response;
    export type MobileAccountAccessState =
        import('../../../shared/dist/types/mobile/index').MobileAccountAccessState;
    export type MobileAccountAccessMode =
        import('../../../shared/dist/types/mobile/index').MobileAccountAccessMode;
    export type MobileOperationEnvelope =
        import('../../../shared/dist/types/mobile/index').MobileOperationEnvelope;
    export type MobileAttachmentInitRequest =
        import('../../../shared/dist/types/mobile/index').MobileAttachmentInitRequest;
    export type MobileEvidenceKindValue =
        import('../../../shared/dist/types/mobile/index').MobileEvidenceKindValue;
    export type MobileAttachmentDescriptor =
        import('../../../shared/dist/types/mobile/index').MobileAttachmentDescriptor;
    export type MobileMultipartIntent =
        import('../../../shared/dist/types/mobile/index').MobileMultipartIntent;
    export type MobileAttachmentCompleteRequest =
        import('../../../shared/dist/types/mobile/index').MobileAttachmentCompleteRequest;
    export type MobileDeletionRequestCurrentResponse =
        import('../../../shared/dist/types/mobile/index').MobileDeletionRequestCurrentResponse;
    export type MobileDeletionRequestCreateResponse =
        import('../../../shared/dist/types/mobile/index').MobileDeletionRequestCreateResponse;
    export type MobileFieldRequestCreate =
        import('../../../shared/dist/types/mobile/index').MobileFieldRequestCreate;
    export type MobileFieldListQuery =
        import('../../../shared/dist/types/mobile/index').MobileFieldListQuery;
    export type MobileAssetSearchQuery =
        import('../../../shared/dist/types/mobile/index').MobileAssetSearchQuery;
    export type MobileInboxQuery =
        import('../../../shared/dist/types/mobile/index').MobileInboxQuery;
    export type MobileSyncRecoveryCommand =
        import('../../../shared/dist/types/mobile/index').MobileSyncRecoveryCommand;
    export type MobileMyWorkQuery =
        import('../../../shared/dist/types/mobile/index').MobileMyWorkQuery;
    export type MobileContextualQrRequest =
        import('../../../shared/dist/types/mobile/index').MobileContextualQrRequest;
    export type MobileWorkOrderCommand =
        import('../../../shared/dist/types/mobile/index').MobileWorkOrderCommand;
    export type MobileWorkOrderCommandResponse =
        import('../../../shared/dist/types/mobile/index').MobileWorkOrderCommandResponse;
    export type MobileDeepLinkAuthorizationRequest =
        import('../../../shared/dist/types/mobile/index').MobileDeepLinkAuthorizationRequest;
    export type MobilePushRegistration =
        import('../../../shared/dist/types/mobile/index').MobilePushRegistration;
    export type MobilePushPayload =
        import('../../../shared/dist/types/mobile/index').MobilePushPayload;
    export type MobileRealtimeSubscription =
        import('../../../shared/dist/types/mobile/index').MobileRealtimeSubscription;
    export type MobileRealtimeRevocationCause =
        import('../../../shared/dist/types/mobile/index').MobileRealtimeRevocationCause;
}
