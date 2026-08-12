/**
 * The backend intentionally remains on the legacy Node resolver while the
 * shared runtime package uses conditional exports. This bridge is types-only;
 * runtime imports still load the reproducible local file dependency.
 */
declare module '@neryth/shared/mobile' {
    export const FacilityCapabilityManifestSchema:
        typeof import('../../../shared/dist/types/mobile/index').FacilityCapabilityManifestSchema;
    export const MobilePrincipalSnapshotSchema:
        typeof import('../../../shared/dist/types/mobile/index').MobilePrincipalSnapshotSchema;
    export const OfflineAuthorizationLeaseSchema:
        typeof import('../../../shared/dist/types/mobile/index').OfflineAuthorizationLeaseSchema;
    export const MobilePushRegistrationSchema:
        typeof import('../../../shared/dist/types/mobile/index').MobilePushRegistrationSchema;
}
