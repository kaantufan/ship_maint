# Mobile V1 privacy, data-flow and store disclosure draft

Status: **DRAFT / LEGAL AND BINARY REVIEW REQUIRED**. This file is a source
inventory, not a privacy policy and not a submitted store declaration.

Apple requires App Privacy answers to include third-party partners and requires
privacy-manifest declarations for applicable app/SDK behavior. Google makes the
developer responsible for a complete Data Safety declaration, including SDK
behavior. Therefore the final answers must be reconciled with the signed IPA/AAB,
Xcode privacy report, Android manifest merger, packet capture and processor
contracts—not only this TypeScript source review.

## Data-flow inventory

| Data | Subject / sensitivity | Collection and source | Local handling | Server/processor path | Purpose | Retention/deletion evidence |
| --- | --- | --- | --- | --- | --- | --- |
| Tenant/workspace identifier | Organization; confidential | User enters or invitation supplies workspace context during sign-in | May be held in active session/scope; no public persistence allowed | Neryth auth API | Route request to the correct tenant | Server retention policy not verified here; account/deletion flow owner: Privacy + Backend |
| Name, email/username, user ID | Personal data; confidential | Existing invited account authenticates and principal snapshot returns from Neryth | User ID/scope in encrypted vault; access token memory-only; refresh token SecureStore | Neryth auth/account tables | Authentication, authorization, support | Deletion API exists; legal/audit retention and public URL remain BLOCKED |
| Role, rank, facility assignment, capability manifest | Employment/operational data; confidential | Server-derived bootstrap | SQLCipher authorization snapshot and lease | Neryth tenant database | Deny-by-default UI/offline authorization | Revocation quarantines pending work; exact server retention not verified |
| Device ID, public key, OS/app risk metadata | Persistent identifier/security metadata; restricted | Generated/derived during device registration | Key material in platform store; access session memory | Neryth device/session tables | Device trust, replay defense, revocation, fraud/security | Device revoke exists; retention after revoke needs policy confirmation |
| Refresh/access tokens and offline lease token | Credentials; restricted | Neryth auth/bootstrap | Access memory-only; refresh SecureStore; lease SQLCipher | Auth/device services | Session and bounded offline authorization | Logout/revoke invalidates server session; local pending evidence may be frozen rather than erased |
| Work order, checklist answers, meter readings, timer/comments | User-generated operational content; confidential | User action and server assignment | SQLCipher cache/journal, scoped by company/principal/facility | Neryth mobile sync API and tenant database | Perform and evidence maintenance | Local until applied/corrected/recovered; server business/audit retention is not approved and blocks release |
| Evidence photo | User content; potentially personal/sensitive | Camera only after permission | Re-encoded JPEG; metadata rejected; AES-GCM ciphertext in backup-excluded private root; no gallery permission/write | Private signed upload -> malware scan -> tenant-scoped attachment ledger | Maintenance evidence | Local ciphertext retained until durable lifecycle; server/object retention is not approved and blocks release; deletion request contract applies subject to lawful retention |
| Attachment hashes, byte size, MIME, object key, scanner receipt | Security/integrity metadata; restricted | Derived from evidence and provider | Encrypted metadata/journal; signed request | Neryth API, private object storage, malware scanner | Idempotency, integrity, cleanup and quarantine | Backend lifecycle records cleanup/absence; real provider retention is NOT RUN |
| Change cursor, operation hash/signature, receipts | Security/operational metadata; confidential | Client/server sync protocol | SQLCipher journal | Neryth sync ledger and tenant database | Delivery truth, deduplication, recovery, audit | Immutable receipts retained per business/audit policy; exact duration is not approved and blocks release |
| Push token and notification routing ID | Device identifier; restricted | APNs/FCM registration after consent | No durable JS persistence required | Neryth push-token table and APNs/FCM | PII-free notification hint | Rotate/revoke with device/session; provider commissioning BLOCKED |
| Deep-link record/facility ID | Operational identifier; confidential | User taps verified app/universal link or notification | Ephemeral; destination reauthorized | Neryth API for destination fetch | Navigation only | Must not be logged in full; Task 6 implementation/device proof BLOCKED |
| IP address, request ID, security audit event | Online identifier/security event; restricted | Transport/server automatically derives | Not stored by mobile app | Neryth edge/API/audit systems | Abuse prevention, incident response | Backend/edge retention and legal basis must be stated in public policy |

## Data minimization boundaries

- The current app configuration blocks audio, gallery/media read, external
  storage, location, contacts, overlays, vibration and advertising ID. Camera is
  the only declared dangerous runtime permission.
- There is no declared mobile advertising, ATT, analytics or crash-reporting SDK
  in `mobile/package.json` at the evidence cut. Adding any such SDK requires a
  privacy inventory, network and consent review before merge.
- Evidence is captured into app ownership, re-encoded, inspected for
  EXIF/GPS/XMP/IPTC residue, encrypted and deleted from plaintext staging.
- Push payloads must contain an opaque event type plus scoped identifiers only;
  never name, email, work title, comment, photo URL, meter value, facility name,
  access token or refresh token.
- Deep links are locators, not authorization. The destination is fetched only
  after current tenant/facility/role/device checks.

## Apple Privacy Manifest draft

The Expo app configuration now declares three required-reason API categories
and the reviewed collected-data inventory. A clean CNG prebuild produces
`mobile/ios/NerythCMMS/PrivacyInfo.xcprivacy` with the same canonical content.
This source/generated match is not signed-binary proof: the mobile client
transmits identifiers and user-generated maintenance content to Neryth, and the
archive privacy report still has to reconcile every embedded SDK.

The proposed source-controlled target for review is
[`PrivacyInfo.expected.xcprivacy`](PrivacyInfo.expected.xcprivacy). It keeps the
three currently generated required-reason entries and conservatively declares:

- name and email address;
- user ID and device ID;
- photos/videos and other user content.

All are marked linked to the user, not used for tracking, and used only for app
functionality. This is a draft. Xcode's signed-archive privacy report and every
embedded SDK manifest must confirm the exact data and required-reason APIs.
Unexpected API categories, tracking domains, analytics purposes or collected
data are a release halt.

### App Privacy / Nutrition Label draft

| App Store data type | Collected | Linked | Tracking | Purpose | Confidence |
| --- | --- | --- | --- | --- | --- |
| Contact Info — Name | Yes | Yes | No | App functionality: principal identity | Source-derived; signed-binary/network proof pending |
| Contact Info — Email Address | Yes | Yes | No | Authentication and account/support functionality | Source-derived; legal wording pending |
| Identifiers — User ID | Yes | Yes | No | Authentication, authorization, sync and security | Source-derived |
| Identifiers — Device ID | Yes | Yes | No | Device trust, push routing, replay prevention | Source-derived; exact Apple classification to confirm |
| User Content — Photos or Videos | Yes, when technician captures evidence | Yes | No | Maintenance evidence | Source-derived; real device/provider proof pending |
| User Content — Other User Content | Yes | Yes | No | Checklist, meter, timer, comments and work completion | Source-derived; Task 6 scope must be reconciled |
| Usage Data — Product Interaction | **No declaration in this draft** | — | No | No analytics SDK/telemetry is source-evidenced | Reopen if telemetry or crash product records interaction |
| Diagnostics | **No declaration in this draft** | — | No | No mobile crash/diagnostic SDK is source-evidenced | Reopen before adding Sentry or equivalent |
| Location | No | — | No | Permission blocked; image metadata rejected | Device permission/network proof pending |
| Advertising Data / Other Tracking | No | — | No | No ads, ATT or advertising ID | Store binary/SDK proof pending |

### Apple account deletion and privacy URLs

- Privacy policy URL: `BLOCKED` until a public, legal-approved HTTPS URL exists.
- In-app account deletion path: current backend supports an authenticated
  request, but final mobile discoverability must be proven.
- Apple review requires account deletion in-app when the app supports account
  creation. Neryth is invite-only and does not create accounts in the mobile
  app; nevertheless an authenticated deletion request is retained as the safer
  user-control path.
- Deletion must explain lawful retention, pending work/evidence behavior and
  administrator-owned company records without claiming immediate physical purge.

## Google Play Data Safety draft

The machine-readable draft is
[`google-data-safety-draft.json`](google-data-safety-draft.json). Human summary:

| Google category | Collected | Shared | Required | Purpose | Deletion |
| --- | --- | --- | --- | --- | --- |
| Personal info: name, email, user IDs | Yes | No independent third-party use claimed | Account required for invite-only service | Account management, app functionality, security | Request path exists; public web resource BLOCKED |
| Photos and videos | Optional by role/workflow | No independent third-party use claimed | Optional unless tenant workflow requires evidence | App functionality | Authenticated request and policy-controlled retention |
| App activity / other user-generated content | Yes when performing work | No independent third-party use claimed | Core function | Maintenance workflow, sync, audit | Policy-controlled; duration is not approved and blocks release |
| Device or other IDs | Yes | APNs/FCM processing requires final processor classification | Core security/push | Security, fraud prevention, app functionality | Revoked/rotated; retention duration is not approved and blocks release |
| Approximate/precise location | No | No | No | Not used | N/A |
| Audio, contacts, browsing, advertising data | No | No | No | Not used | N/A |

`Shared: No` is provisional. Google distinguishes certain service-provider
processing from sharing, but the final answer depends on executed contracts and
actual APNs/FCM, storage, scanner and operational providers. Legal/Privacy owns
the classification; source authors do not.

The intended security answers are:

- data encrypted in transit: **Yes**, subject to signed-build proxy evidence;
- users can request deletion: **Yes**, only after the public deletion resource
  and in-app path pass end-to-end review;
- independent security review: **No claim** unless a qualifying completed review
  exists and Google permits the declaration.

## Authenticated deletion URL contract

The store-facing deletion web resource must be public and discoverable without
reinstalling the app, but it must not accept an unauthenticated destructive
request. Required flow:

1. Public HTTPS page names **Neryth CMMS**, explains what account/data deletion
   covers, what may be retained and how to contact support.
2. `Start deletion request` sends the user to the canonical Neryth tenant login;
   the public page never accepts tenant, user or record IDs as authority.
3. After authentication, the server derives company and principal from the
   session, requires fresh auth/step-up, shows pending offline/evidence impact,
   and creates an idempotent deletion request.
4. The response exposes a random request reference and status—not internal user,
   company, audit or object-storage IDs.
5. Status lookup requires the same authenticated principal or a separately
   verified support process. Enumeration returns one canonical not-found shape.
6. Cancellation, legal hold, completion and retention exceptions are audited
   with allowlisted metadata; no request body, token or evidence is logged.

Required negative tests: foreign tenant, foreign principal, expired session,
CSRF, replayed idempotency key with changed body, open redirect, ID enumeration,
role elevation, pending evidence and already-completed request.

## Retention decisions still required

| Decision | Owner | Release evidence |
| --- | --- | --- |
| Account/profile retention after deletion request | Privacy + Legal + Backend | Published policy plus verified deletion job/report |
| Work order and audit retention for maritime customers | Legal + Product | Tenant contract/class obligation mapping; no generic duration invented |
| Object/evidence retention and cleanup SLA | Product + Storage + Security | Provider lifecycle test, deletion receipts, backup/version expiration |
| Device/session/security-event retention | Security + Privacy | Abuse need, bounded duration, access/audit controls |
| Push-token retention | Mobile + Backend | Revoke/rotation tests and provider removal confirmation |

## Release reconciliation procedure

1. Generate signed IPA/AAB from the immutable release commit.
2. Export the Xcode privacy report and merged Android manifest/SDK dependency
   inventory; preserve hashes with the artifact attestation.
3. Capture traffic for every EN/TR/AR flow without bypassing TLS policy; list
   every domain, request category and data type, never raw secrets/content.
4. Compare the results with this table, the expected manifest and the Play
   draft using `scripts/mobile-security/privacy-diff.sh`.
5. Privacy/Legal signs the public policy and store answers. Security signs the
   technical inventory. Product signs feature/claim truth. Any mismatch blocks
   submission until both code and disclosures converge.

## Official sources

- [Apple App Privacy details](https://developer.apple.com/app-store/app-privacy-details/)
- [Apple privacy manifest files](https://developer.apple.com/documentation/bundleresources/privacy-manifest-files)
- [Apple required-reason APIs](https://developer.apple.com/documentation/bundleresources/describing-use-of-required-reason-api)
- [Apple App Review Guidelines 5.1](https://developer.apple.com/app-store/review/guidelines/)
- [Google Play Data Safety](https://support.google.com/googleplay/android-developer/answer/10787469)
- [Google Play User Data policy](https://support.google.com/googleplay/android-developer/answer/10144311)
- [Google Play account deletion](https://support.google.com/googleplay/android-developer/answer/13327111)
