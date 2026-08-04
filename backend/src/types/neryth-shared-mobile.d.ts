/**
 * The backend still compiles with TypeScript's legacy Node resolver while the
 * shared runtime package uses modern conditional exports. Keep this bridge as
 * types-only metadata; runtime code still resolves the reproducible
 * `@neryth/shared/mobile` file dependency and consumes its actual Zod schemas.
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
